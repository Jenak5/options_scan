import { afterEach, describe, expect, it, vi } from "vitest";
import {
  editTelegramMessage,
  sendTelegramAlert,
  sendTelegramAlertWithButton,
  telegramAlertsOff,
} from "@/app/lib/telegram";

const TOKEN = "fixture-telegram-bot";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubTelegram() {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN);
  vi.stubEnv("TELEGRAM_CHAT_ID", "100");
  vi.stubEnv("TELEGRAM_MUTE_OTHER", "0");
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  return { fetchMock, info };
}

describe("TELEGRAM_ALERTS_OFF master switch", () => {
  it("is on only when the variable is 1", () => {
    expect(telegramAlertsOff({})).toBe(false);
    expect(telegramAlertsOff({ TELEGRAM_ALERTS_OFF: "0" })).toBe(false);
    expect(telegramAlertsOff({ TELEGRAM_ALERTS_OFF: "1" })).toBe(true);
    expect(telegramAlertsOff({ TELEGRAM_ALERTS_OFF: " 1 " })).toBe(true);
  });

  it("skips every category, button sends and edits, and logs each skip", async () => {
    const { fetchMock, info } = stubTelegram();
    vi.stubEnv("TELEGRAM_ALERTS_OFF", "1");

    await expect(sendTelegramAlert("<b>Other</b> alert")).resolves.toBe(true);
    await expect(sendTelegramAlert("<b>AVWAP</b> open", "avwap")).resolves.toBe(true);
    await expect(sendTelegramAlert("<b>Scanner</b> warning", "system")).resolves.toBe(true);
    await expect(sendTelegramAlertWithButton("<b>AVWAP</b> repeat", "ack:abcd1234")).resolves.toEqual({ ok: true, messageId: null });
    await expect(editTelegramMessage(7, "<b>AVWAP</b> acknowledged")).resolves.toBe(true);

    expect(fetchMock).not.toHaveBeenCalled();
    const logs = info.mock.calls.map((call) => String(call[0]));
    expect(logs.filter((line) => line.startsWith("Telegram alerts off"))).toHaveLength(5);
    expect(logs.join(" ")).toContain("skipped avwap: AVWAP open");
    expect(logs.join(" ")).toContain("skipped system: Scanner warning");
    expect(logs.join(" ")).not.toContain(TOKEN);
  });

  it("sends as before when the variable is unset or 0", async () => {
    const { fetchMock } = stubTelegram();
    vi.stubEnv("TELEGRAM_ALERTS_OFF", "0");
    await expect(sendTelegramAlert("hello", "avwap")).resolves.toBe(true);
    await expect(sendTelegramAlertWithButton("hello", "ack:abcd1234")).resolves.toEqual({ ok: true, messageId: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
