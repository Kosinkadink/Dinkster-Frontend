import { describe, expect, it } from "vitest";
import { canProveLocalUploadForBaseUrl } from "../src/dinkster-local-upload.js";

describe("canProveLocalUploadForBaseUrl", () => {
  it("allows loopback engine targets and same-machine relative origins", () => {
    expect(
      canProveLocalUploadForBaseUrl(
        "http://127.0.0.1:8188",
        "http://localhost:5173",
      ),
    ).toBe(true);
    expect(
      canProveLocalUploadForBaseUrl(
        "http://localhost:8188",
        "https://app.dinkster.ai",
      ),
    ).toBe(true);
    expect(
      canProveLocalUploadForBaseUrl(
        "http://[::1]:8188",
        "http://127.0.0.1:5173",
      ),
    ).toBe(true);
    expect(canProveLocalUploadForBaseUrl("", "http://127.0.0.1:8188")).toBe(
      true,
    );
  });

  it("skips loopback proof probes for non-loopback IP literals and remote hostnames from local UI", () => {
    expect(
      canProveLocalUploadForBaseUrl(
        "http://192.168.1.50:8188",
        "http://localhost:5173",
      ),
    ).toBe(false);
    expect(
      canProveLocalUploadForBaseUrl(
        "http://192.168.1.50:8188",
        "https://app.dinkster.ai",
      ),
    ).toBe(false);
    expect(
      canProveLocalUploadForBaseUrl(
        "http://100.64.10.5:8188",
        "http://127.0.0.1:5173",
      ),
    ).toBe(false);
    expect(
      canProveLocalUploadForBaseUrl(
        "http://ripperpc:8188",
        "http://localhost:5173",
      ),
    ).toBe(false);
    expect(
      canProveLocalUploadForBaseUrl(
        "https://cloud.dinkster.ai",
        "http://127.0.0.1:5173",
      ),
    ).toBe(false);
  });

  it("preserves tunnel/hostname proof eligibility when hosted UI connects to a non-IP tunnel hostname", () => {
    expect(
      canProveLocalUploadForBaseUrl(
        "https://engine.example",
        "https://editor.example",
      ),
    ).toBe(true);
  });
});
