import { msgText, diagnostic } from "../i18n/messages.ts";
import type {
  AttachmentMeta,
  BotConfig,
  BotMetaResponse,
  BotUpgradeCheckInfo,
  BotUpgradeRunInfo,
  BotUpgradeTarget,
  ConnectionStatus,
  DesktopEventEnvelope,
  GroupMode,
  LifecycleActionResponse,
  ProjectFileRef,
} from "@/types/workbench";

export interface SendMessagePayload {
  chat_id: string;
  message_id: string;
  idempotency_key?: string;
  sender_name?: string;
  is_group: boolean;
  text: string;
  reply_to_text?: string;
  mentions?: string[];
  direct_bot_callback?: boolean;
  attachment_ids?: string[];
  project_files?: ProjectFileRef[];
}

export interface ContextSyncPayload {
  project_id: string;
  project_name: string;
  work_dir: string;
  background: string;
  write_dirs: string[];
  is_group: boolean;
  group_member?: boolean;
  group_enabled?: boolean;
  group_mode?: GroupMode;
  group_max_turns?: number;
}

export interface BotClientCallbacks {
  onStatusChange: (botId: string, status: ConnectionStatus, error?: string) => void;
  onMeta: (botId: string, meta: BotMetaResponse, latencyMs: number) => void;
  onEvent: (botId: string, event: DesktopEventEnvelope) => void;
  getLastSeq: (botId: string) => number;
}

function httpFailure(detail: string | undefined, fallback: string): Error {
  return new Error(detail ? diagnostic(detail, fallback) : fallback);
}

export function buildBotBaseUrl(bot: Pick<BotConfig, "host" | "port">): string {
  const host = (bot.host || "127.0.0.1").trim();
  return `http://${host}:${bot.port}`;
}

export function buildBotWsUrl(
  bot: Pick<BotConfig, "host" | "port" | "token">,
  afterSeq: number,
): string {
  const host = (bot.host || "127.0.0.1").trim();
  const params = new URLSearchParams({
    token: bot.token,
    after_seq: String(Math.max(0, afterSeq)),
  });
  return `ws://${host}:${bot.port}/api/v1/ws?${params.toString()}`;
}

export async function probeBotMeta(
  bot: Pick<BotConfig, "host" | "port" | "token">,
): Promise<{ meta: BotMetaResponse; latencyMs: number }> {
  const started = performance.now();
  const resp = await fetch(`${buildBotBaseUrl(bot)}/api/v1/meta`, {
    headers: { Authorization: `Bearer ${bot.token}` },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const meta = (await resp.json()) as BotMetaResponse;
  return { meta, latencyMs: Math.round(performance.now() - started) };
}

export async function shutdownBot(
  bot: Pick<BotConfig, "host" | "port" | "token">,
): Promise<LifecycleActionResponse> {
  const resp = await fetch(`${buildBotBaseUrl(bot)}/api/v1/lifecycle/shutdown`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bot.token}` },
  });
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as { error?: string };
    throw httpFailure(err.error, msgText("shutdownFailedHTTP", resp.status));
  }
  return (await resp.json()) as LifecycleActionResponse;
}

export async function restartBot(
  bot: Pick<BotConfig, "host" | "port" | "token">,
): Promise<LifecycleActionResponse> {
  const resp = await fetch(`${buildBotBaseUrl(bot)}/api/v1/lifecycle/restart`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bot.token}` },
  });
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as { error?: string };
    throw httpFailure(err.error, msgText("restartFailedHTTP", resp.status));
  }
  return (await resp.json()) as LifecycleActionResponse;
}

export async function checkBotUpgrade(
  bot: Pick<BotConfig, "host" | "port" | "token">,
): Promise<BotUpgradeCheckInfo> {
  const resp = await fetch(`${buildBotBaseUrl(bot)}/api/v1/upgrade/check`, {
    method: "GET",
    headers: { Authorization: `Bearer ${bot.token}` },
  });
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as { error?: string };
    throw httpFailure(err.error, msgText("updateCheckFailedHTTP", resp.status));
  }
  return (await resp.json()) as BotUpgradeCheckInfo;
}

export async function runBotUpgrade(
  bot: Pick<BotConfig, "host" | "port" | "token">,
  target: BotUpgradeTarget = "all",
  expectedTag = "",
): Promise<BotUpgradeRunInfo> {
  const resp = await fetch(`${buildBotBaseUrl(bot)}/api/v1/upgrade/run`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bot.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      target,
      expected_tag: expectedTag,
    }),
  });
  if (!resp.ok) {
    const err = (await resp.json().catch(() => ({}))) as { error?: string };
    throw httpFailure(err.error, msgText("upgradeFailedHTTP", resp.status));
  }
  return (await resp.json()) as BotUpgradeRunInfo;
}

export class BotConnection {
  private bot: BotConfig;
  private callbacks: BotClientCallbacks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closed = false;
  private backoffMs = 800;

  constructor(bot: BotConfig, callbacks: BotClientCallbacks) {
    this.bot = { ...bot };
    this.callbacks = callbacks;
  }

  public updateConfig(bot: BotConfig): void {
    const changed =
      this.bot.host !== bot.host ||
      this.bot.port !== bot.port ||
      this.bot.token !== bot.token ||
      this.bot.enabled !== bot.enabled;
    this.bot = { ...bot };
    if (changed) {
      this.disconnect(false);
      if (this.bot.enabled) {
        this.connect();
      }
    }
  }

  public connect(): void {
    if (!this.bot.enabled) {
      this.callbacks.onStatusChange(this.bot.id, "offline");
      return;
    }
    this.closed = false;
    this.clearTimers();
    this.callbacks.onStatusChange(this.bot.id, "connecting");

    probeBotMeta(this.bot)
      .then(({ meta, latencyMs }) => {
        if (this.closed) return;
        this.callbacks.onMeta(this.bot.id, meta, latencyMs);
        this.openSocket();
      })
      .catch((err) => {
        if (this.closed) return;
        this.callbacks.onStatusChange(
          this.bot.id,
          "offline",
          err instanceof Error ? err.message : msgText("connectionFailed"),
        );
        this.scheduleReconnect();
      });
  }

  public disconnect(permanent = true): void {
    if (permanent) {
      this.closed = true;
    }
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
    this.callbacks.onStatusChange(this.bot.id, "offline");
  }

  /** Called on OS wake-from-sleep or visibility regain to immediately catch up missed seq_id events. */
  public async syncNow(): Promise<void> {
    if (!this.bot.enabled || this.closed) return;
    const afterSeq = this.callbacks.getLastSeq(this.bot.id);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "sync", after_seq: afterSeq }));
      return;
    }
    try {
      await this.catchUpHttp(afterSeq);
      this.connect();
    } catch {
      this.connect();
    }
  }

  public async catchUpHttp(afterSeq: number): Promise<void> {
    const url = `${buildBotBaseUrl(this.bot)}/api/v1/events?after_seq=${Math.max(0, afterSeq)}&limit=500`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${this.bot.token}` },
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as { events: DesktopEventEnvelope[] };
    for (const ev of data.events || []) {
      this.callbacks.onEvent(this.bot.id, ev);
    }
  }

  public async sendMessage(payload: SendMessagePayload): Promise<{ accepted: boolean; duplicate: boolean }> {
    const resp = await fetch(`${buildBotBaseUrl(this.bot)}/api/v1/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.bot.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw httpFailure(err.error, `HTTP ${resp.status}`);
    }
    return (await resp.json()) as { accepted: boolean; duplicate: boolean };
  }

  public async cancelChat(chatId: string, isGroup: boolean): Promise<void> {
    const resp = await fetch(
      `${buildBotBaseUrl(this.bot)}/api/v1/chats/${encodeURIComponent(chatId)}/cancel`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.bot.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ is_group: isGroup }),
      },
    );
    if (!resp.ok) {
      throw new Error(msgText("cancellationFailedHTTP", resp.status));
    }
  }

  public async syncContext(chatId: string, payload: ContextSyncPayload): Promise<void> {
    const resp = await fetch(
      `${buildBotBaseUrl(this.bot)}/api/v1/chats/${encodeURIComponent(chatId)}/context`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.bot.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw httpFailure(err.error, msgText("contextSyncFailedHTTP", resp.status));
    }
  }

  public async uploadAttachment(file: File): Promise<AttachmentMeta> {
    const form = new FormData();
    form.append("file", file, file.name);
    const resp = await fetch(`${buildBotBaseUrl(this.bot)}/api/v1/attachments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.bot.token}` },
      body: form,
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw httpFailure(err.error, msgText("uploadFailedHTTP", resp.status));
    }
    const meta = (await resp.json()) as AttachmentMeta;
    meta.botId = this.bot.id;
    return meta;
  }

  public async fetchAttachmentBlob(attachmentId: string): Promise<Blob> {
    const resp = await fetch(
      `${buildBotBaseUrl(this.bot)}/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
      { headers: { Authorization: `Bearer ${this.bot.token}` } },
    );
    if (!resp.ok) {
      throw new Error(msgText("attachmentDownloadFailedHTTP", resp.status));
    }
    return resp.blob();
  }

  public attachmentPreviewUrl(attachmentId: string): string {
    return `${buildBotBaseUrl(this.bot)}/api/v1/attachments/${encodeURIComponent(attachmentId)}?token=${encodeURIComponent(this.bot.token)}`;
  }

  private openSocket(): void {
    if (this.closed) return;
    const afterSeq = this.callbacks.getLastSeq(this.bot.id);
    const ws = new WebSocket(buildBotWsUrl(this.bot, afterSeq));
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed) return;
      this.backoffMs = 800;
      this.callbacks.onStatusChange(this.bot.id, "online");
      this.pingTimer = window.setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20_000);
    };

    ws.onmessage = (ev) => {
      try {
        const frame = JSON.parse(String(ev.data)) as {
          type: string;
          bot?: BotMetaResponse;
          event?: DesktopEventEnvelope;
        };
        if (frame.type === "hello_ack" && frame.bot) {
          this.callbacks.onMeta(this.bot.id, frame.bot, 0);
        } else if (frame.type === "event" && frame.event) {
          this.callbacks.onEvent(this.bot.id, frame.event);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      if (!this.closed) {
        this.callbacks.onStatusChange(this.bot.id, "error", msgText("webSocketDisconnected"));
      }
    };

    ws.onclose = () => {
      this.clearTimers();
      this.ws = null;
      if (!this.closed) {
        this.callbacks.onStatusChange(this.bot.id, "offline");
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 1.8, 12_000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
