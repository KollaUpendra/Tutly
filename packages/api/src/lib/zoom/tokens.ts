import type { Db } from "@tutly/db";

import {
  ZoomApiError,
  refreshZoomTokens,
  type FetchLike,
  type ZoomTokenResponse,
} from "./client";
import { getZoomConfig, type ZoomConfig } from "./config";
import {
  decryptZoomToken,
  encryptZoomToken,
  hashOAuthState,
} from "./crypto";

const EXPIRY_BUFFER_MS = 60 * 1000;

/** Per-instructor in-flight refresh lock to coalesce concurrent refreshes. */
const refreshLocks = new Map<string, Promise<string>>();

export class ZoomReauthRequiredError extends Error {
  constructor(message = "Zoom connection requires re-authentication") {
    super(message);
    this.name = "ZoomReauthRequiredError";
  }
}

export interface TokenRefreshDeps {
  config?: ZoomConfig;
  fetchFn?: FetchLike;
  refreshFn?: (
    refreshToken: string,
    opts?: { config?: ZoomConfig; fetchFn?: FetchLike },
  ) => Promise<ZoomTokenResponse>;
  now?: () => Date;
}

/**
 * Returns a valid decrypted Zoom access token for the instructor.
 * - Proactively refreshes when `expiresAt` is within 60 seconds.
 * - Uses a per-instructor promise lock so concurrent calls perform exactly ONE refresh.
 * - Persists the rotated `refresh_token` encrypted with AES-256-GCM.
 * - Marks connection status `reauth_required` on `invalid_grant` / revoked token.
 */
export async function getValidZoomAccessToken(
  db: Db,
  instructorId: string,
  deps: TokenRefreshDeps = {},
): Promise<string> {
  const now = deps.now ?? (() => new Date());
  const config = deps.config ?? getZoomConfig();

  const connection = await db.zoomConnection.findUnique({
    where: { instructorId },
  });

  if (!connection || connection.status === "disconnected") {
    throw new ZoomReauthRequiredError("Zoom account is not connected");
  }
  if (connection.status === "reauth_required") {
    throw new ZoomReauthRequiredError(
      "Zoom token expired or was revoked. Please reconnect your Zoom account.",
    );
  }

  const expiresSoon =
    connection.expiresAt.getTime() - now().getTime() <= EXPIRY_BUFFER_MS;

  if (!expiresSoon) {
    return decryptZoomToken(
      connection.accessTokenEncrypted,
      config.encryptionKeyHex,
    );
  }

  // Coalesce concurrent refresh requests per instructor
  const existingLock = refreshLocks.get(instructorId);
  if (existingLock) {
    return existingLock;
  }

  const refreshPromise = (async () => {
    try {
      const latest = await db.zoomConnection.findUnique({
        where: { instructorId },
      });
      if (!latest || latest.status !== "connected") {
        throw new ZoomReauthRequiredError(
          "Zoom connection is unavailable or requires re-authentication",
        );
      }

      // Re-check in case another process/call refreshed before we acquired the lock
      if (latest.expiresAt.getTime() - now().getTime() > EXPIRY_BUFFER_MS) {
        return decryptZoomToken(
          latest.accessTokenEncrypted,
          config.encryptionKeyHex,
        );
      }

      const currentRefreshToken = decryptZoomToken(
        latest.refreshTokenEncrypted,
        config.encryptionKeyHex,
      );

      const refreshFn = deps.refreshFn ?? refreshZoomTokens;
      const tokens = await refreshFn(currentRefreshToken, {
        config,
        fetchFn: deps.fetchFn,
      });

      const newExpiresAt = new Date(
        now().getTime() + (tokens.expires_in ?? 3600) * 1000,
      );

      await db.zoomConnection.update({
        where: { instructorId },
        data: {
          accessTokenEncrypted: encryptZoomToken(
            tokens.access_token,
            config.encryptionKeyHex,
          ),
          refreshTokenEncrypted: encryptZoomToken(
            tokens.refresh_token,
            config.encryptionKeyHex,
          ),
          expiresAt: newExpiresAt,
          status: "connected",
        },
      });

      return tokens.access_token;
    } catch (err) {
      const isInvalidGrant =
        err instanceof ZoomApiError &&
        (err.status === 400 || err.status === 401) &&
        (err.message.toLowerCase().includes("invalid_grant") ||
          err.message.toLowerCase().includes("revoked") ||
          JSON.stringify(err.rawBody ?? "")
            .toLowerCase()
            .includes("invalid_grant"));

      if (isInvalidGrant) {
        await db.zoomConnection
          .update({
            where: { instructorId },
            data: { status: "reauth_required" },
          })
          .catch(() => undefined);
        throw new ZoomReauthRequiredError(
          "Zoom refresh token is invalid or revoked. Please reconnect your Zoom account.",
        );
      }

      throw err;
    } finally {
      refreshLocks.delete(instructorId);
    }
  })();

  refreshLocks.set(instructorId, refreshPromise);
  return refreshPromise;
}

/**
 * Atomically verifies and consumes an OAuth state token by its SHA-256 hash.
 * Rejects missing, unknown, expired, or replayed states.
 */
export async function consumeOAuthState(
  db: Db,
  rawState: string | null | undefined,
  now = new Date(),
): Promise<{ userId: string }> {
  if (!rawState || !rawState.trim()) {
    throw new Error("Missing OAuth state parameter");
  }

  const stateHash = hashOAuthState(rawState.trim());

  // Atomic deleteMany ensures replay attempts see count === 0
  const stateRecord = await db.zoomOAuthState.findUnique({
    where: { stateHash },
    select: { id: true, userId: true, expiresAt: true },
  });

  if (!stateRecord) {
    throw new Error("Invalid or already used OAuth state");
  }

  const deleted = await db.zoomOAuthState.deleteMany({
    where: {
      id: stateRecord.id,
      stateHash,
      expiresAt: { gt: now },
    },
  });

  if (deleted.count !== 1) {
    // Clean up if expired
    if (stateRecord.expiresAt <= now) {
      await db.zoomOAuthState
        .deleteMany({ where: { id: stateRecord.id } })
        .catch(() => undefined);
      throw new Error("OAuth state has expired");
    }
    throw new Error("OAuth state has already been consumed");
  }

  return { userId: stateRecord.userId };
}

/** Test helper to confirm no lingering locks exist between test cases. */
export function _resetRefreshLocksForTest(): void {
  refreshLocks.clear();
}
