import { describe, expect, it, vi } from "vitest";
import {
  AUTO_LOGIN_COOLDOWN_MS,
  AUTO_LOGIN_STORAGE_KEY,
  DAEMON_PROBE_URL,
  detectLocalDaemon,
  isDaemonVersion,
  mayAutoStart,
  pickDaemonAutoLoginProvider,
  readLastAutoStart,
  rememberAutoStart,
} from "./daemon-login";

const reply = (status: number, body: string) =>
  vi.fn().mockResolvedValue(new Response(body, { status }));

describe("isDaemonVersion", () => {
  it.each(["1.0.60", "1.0.58\n", " 2.13.0 ", "1.0.58-jammy"])(
    "accepts %s",
    (v) => expect(isDaemonVersion(v)).toBe(true),
  );

  it.each(["", "<html>nginx</html>", "1.0", "v1.0.60", "1.0.60 extra"])(
    "rejects %s",
    (v) => expect(isDaemonVersion(v)).toBe(false),
  );
});

describe("detectLocalDaemon", () => {
  it("asks the version endpoint without credentials", async () => {
    const fetchFn = reply(200, "1.0.60");
    await expect(detectLocalDaemon(fetchFn)).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledWith(
      DAEMON_PROBE_URL,
      expect.objectContaining({ credentials: "omit", mode: "cors" }),
    );
  });

  it("ignores another server on the port", async () => {
    await expect(
      detectLocalDaemon(reply(200, "<!DOCTYPE html><html>nginx</html>")),
    ).resolves.toBe(false);
  });

  it("is false for other status codes", async () => {
    await expect(detectLocalDaemon(reply(404, "1.0.60"))).resolves.toBe(false);
  });

  it("is false when nothing listens", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(detectLocalDaemon(fetchFn)).resolves.toBe(false);
  });

  it("gives up after the timeout", async () => {
    const fetchFn = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    await expect(
      detectLocalDaemon(fetchFn as unknown as typeof fetch, 10),
    ).resolves.toBe(false);
  });
});

describe("pickDaemonAutoLoginProvider", () => {
  it("takes the first OIDC provider with the flag", () => {
    expect(
      pickDaemonAutoLoginProvider([
        { id: "a", name: "A", type: "oidc", daemonAutoLogin: false },
        { id: "b", name: "B", type: "saml", daemonAutoLogin: true },
        { id: "c", name: "C", type: "oidc", daemonAutoLogin: true },
      ])?.id,
    ).toBe("c");
  });

  it("is null without such a provider", () => {
    expect(pickDaemonAutoLoginProvider(undefined)).toBeNull();
    expect(
      pickDaemonAutoLoginProvider([{ id: "a", name: "A", type: "oidc" }]),
    ).toBeNull();
  });
});

describe("mayAutoStart", () => {
  const now = 1_000_000_000;

  it("starts on a plain login page", () => {
    expect(mayAutoStart("?redirect=%2Fs%2Fit", null, now)).toBe(true);
  });

  it("never right after logging out", () => {
    expect(mayAutoStart("?logout=1", null, now)).toBe(false);
  });

  it("waits out the cooldown after an automatic start", () => {
    expect(mayAutoStart("", now - 1000, now)).toBe(false);
    expect(mayAutoStart("", now - AUTO_LOGIN_COOLDOWN_MS, now)).toBe(true);
  });

  it("ignores a start time in the future", () => {
    expect(mayAutoStart("", now + 5000, now)).toBe(true);
  });
});

describe("auto start memory", () => {
  it("round-trips through storage", () => {
    rememberAutoStart(sessionStorage, 42);
    expect(sessionStorage.getItem(AUTO_LOGIN_STORAGE_KEY)).toBe("42");
    expect(readLastAutoStart(sessionStorage)).toBe(42);
  });

  it("tolerates missing or broken storage", () => {
    expect(readLastAutoStart(null)).toBeNull();
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    expect(readLastAutoStart(broken)).toBeNull();
    expect(() => rememberAutoStart(broken, 1)).not.toThrow();
  });
});
