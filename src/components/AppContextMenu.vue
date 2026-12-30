<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "@/i18n";
import { stripAttachmentTextBlocks } from "@/services/apiChat";
import { getViewingVersion } from "@/services/replyVersions";
import { useWorkbenchStore } from "@/stores/workbench";
import type { ChatMessage } from "@/types/workbench";

type EditableEl = HTMLTextAreaElement | HTMLInputElement;

interface TextInputContext {
  kind: "input";
  x: number;
  y: number;
  el: EditableEl;
  selStart: number;
  selEnd: number;
  selectedText: string;
  allowCopyCut: boolean;
  hasValue: boolean;
}

interface GeneralContext {
  kind: "general";
  x: number;
  y: number;
  selectedText: string;
  msg: ChatMessage | null;
}

type AppContextMenuState = TextInputContext | GeneralContext;

const TEXT_INPUT_TYPES = new Set(["", "text", "search", "url", "email", "tel", "password"]);

const store = useWorkbenchStore();
const { t } = useI18n();
const menu = ref<AppContextMenuState | null>(null);
const menuRef = ref<HTMLElement | null>(null);

function isEditableElement(target: EventTarget | null): target is EditableEl {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement) {
    return !target.disabled && !target.readOnly;
  }
  if (target instanceof HTMLInputElement) {
    if (target.disabled || target.readOnly) return false;
    return TEXT_INPUT_TYPES.has((target.type || "").toLowerCase());
  }
  return false;
}

function clampMenuCoords(x: number, y: number, estimatedItems: number): { x: number; y: number } {
  const menuW = 216;
  const menuH = Math.max(48, estimatedItems * 34 + 16);
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - menuW - 8)),
    y: Math.max(8, Math.min(y, window.innerHeight - menuH - 8)),
  };
}

function closeMenu(): void {
  menu.value = null;
}

function handleContextMenu(ev: MouseEvent): void {
  if (ev.defaultPrevented) {
    closeMenu();
    return;
  }
  // Allow Shift+Right-Click in local dev builds for WebView inspection.
  if (import.meta.env.DEV && ev.shiftKey) {
    closeMenu();
    return;
  }
  ev.preventDefault();

  const target = ev.target;
  if (isEditableElement(target)) {
    const selStart = target.selectionStart ?? 0;
    const selEnd = target.selectionEnd ?? 0;
    const selectedText = selEnd > selStart ? target.value.slice(selStart, selEnd) : "";
    const isPassword = target instanceof HTMLInputElement && target.type.toLowerCase() === "password";
    const pos = clampMenuCoords(ev.clientX, ev.clientY, 4);
    menu.value = {
      kind: "input",
      x: pos.x,
      y: pos.y,
      el: target,
      selStart,
      selEnd,
      selectedText,
      allowCopyCut: !isPassword && selectedText.length > 0,
      hasValue: target.value.length > 0,
    };
    return;
  }

  const selectedText = window.getSelection()?.toString() ?? "";
  const msgEl = target instanceof Element ? target.closest("[data-msg-id]") : null;
  const msgId = msgEl?.getAttribute("data-msg-id") ?? "";
  const found = msgId ? store.activeMessages.find((m) => m.id === msgId) ?? null : null;
  const msg = found && found.kind !== "context_divider" ? found : null;

  const hasSelection = selectedText.trim().length > 0;
  if (!hasSelection && !msg) {
    closeMenu();
    return;
  }

  const inTopic = store.activeTarget?.kind === "requirement";
  const itemCount = (hasSelection ? 1 : 0) + (msg ? 2 + (inTopic ? 2 : 1) : 0);
  const pos = clampMenuCoords(ev.clientX, ev.clientY, itemCount);
  menu.value = {
    kind: "general",
    x: pos.x,
    y: pos.y,
    selectedText,
    msg,
  };
}

function handleGlobalMouseDown(ev: MouseEvent): void {
  if (!menu.value) return;
  const el = menuRef.value;
  if (el && ev.target instanceof Node && el.contains(ev.target)) return;
  closeMenu();
}

function handleGlobalKeydown(ev: KeyboardEvent): void {
  if (ev.key === "Escape" && menu.value) {
    closeMenu();
  }
}

async function copyText(text: string, emptyHint: string): Promise<void> {
  if (!text) {
    store.showToast(emptyHint);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    store.showToast(t("ctxMenu.copied"));
  } catch {
    store.showToast(t("ctxMenu.copyFailed"));
  }
}

async function handleInputCut(): Promise<void> {
  const cur = menu.value;
  if (!cur || cur.kind !== "input" || !cur.allowCopyCut) return;
  closeMenu();
  try {
    await navigator.clipboard.writeText(cur.selectedText);
    cur.el.focus();
    cur.el.setRangeText("", cur.selStart, cur.selEnd, "start");
    cur.el.dispatchEvent(new Event("input", { bubbles: true }));
  } catch {
    store.showToast(t("ctxMenu.cutFailed"));
  }
}

async function handleInputCopy(): Promise<void> {
  const cur = menu.value;
  if (!cur || cur.kind !== "input" || !cur.allowCopyCut) return;
  closeMenu();
  await copyText(cur.selectedText, t("ctxMenu.noSelection"));
}

async function handleInputPaste(): Promise<void> {
  const cur = menu.value;
  if (!cur || cur.kind !== "input") return;
  closeMenu();
  try {
    const clip = await navigator.clipboard.readText();
    cur.el.focus();
    cur.el.setRangeText(clip, cur.selStart, cur.selEnd, "end");
    cur.el.dispatchEvent(new Event("input", { bubbles: true }));
  } catch {
    store.showToast(t("ctxMenu.pasteFailed"));
  }
}

function handleInputSelectAll(): void {
  const cur = menu.value;
  if (!cur || cur.kind !== "input" || !cur.hasValue) return;
  closeMenu();
  cur.el.focus();
  cur.el.select();
}

async function handleCopySelection(): Promise<void> {
  const cur = menu.value;
  if (!cur || cur.kind !== "general") return;
  closeMenu();
  await copyText(cur.selectedText, t("ctxMenu.noSelection"));
}

async function handleCopyMessage(): Promise<void> {
  const cur = menu.value;
  if (!cur || cur.kind !== "general" || !cur.msg) return;
  closeMenu();
  await copyText(cur.msg.text, t("ctxMenu.noMessageText"));
}

function handleReplyMessage(): void {
  const cur = menu.value;
  if (!cur || cur.kind !== "general" || !cur.msg) return;
  const msg = cur.msg;
  const sel = cur.selectedText.trim();
  closeMenu();
  const vm = getViewingVersion(msg, store.viewingVersionByMsgId[msg.id]);
  const cleanText = stripAttachmentTextBlocks(vm.version.text).trim() || vm.version.text.trim();
  const excerptSource = sel.length >= 2 ? sel : cleanText;
  store.replyDraft = {
    messageId: msg.id,
    senderName: vm.version.senderName || msg.senderName,
    excerpt: excerptSource.replace(/\s+/g, " ").slice(0, 140) || t("msg.attachmentPlaceholder"),
    ...(sel.length >= 2 ? { selectedText: sel.slice(0, 6000) } : {}),
    ...(vm.total > 1 ? { versionId: vm.version.versionId, versionIndex: vm.index } : {}),
  };
}

function handleTogglePin(): void {
  const cur = menu.value;
  if (!cur || cur.kind !== "general" || !cur.msg) return;
  const msg = cur.msg;
  closeMenu();
  void store.toggleMessagePin(msg.chatId, msg.id);
}

function handleForkTopic(): void {
  const cur = menu.value;
  if (!cur || cur.kind !== "general" || !cur.msg) return;
  const msg = cur.msg;
  closeMenu();
  void store.forkTopicFromMessage(msg.chatId, msg.id);
}

onMounted(() => {
  window.addEventListener("contextmenu", handleContextMenu);
  window.addEventListener("mousedown", handleGlobalMouseDown, true);
  window.addEventListener("keydown", handleGlobalKeydown);
  window.addEventListener("scroll", closeMenu, true);
  window.addEventListener("blur", closeMenu);
});

onBeforeUnmount(() => {
  window.removeEventListener("contextmenu", handleContextMenu);
  window.removeEventListener("mousedown", handleGlobalMouseDown, true);
  window.removeEventListener("keydown", handleGlobalKeydown);
  window.removeEventListener("scroll", closeMenu, true);
  window.removeEventListener("blur", closeMenu);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="menu"
      ref="menuRef"
      class="mf-context-menu mf-context-menu-app"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
      @contextmenu.prevent
    >
      <template v-if="menu.kind === 'input'">
        <button
          type="button"
          class="mf-context-menu-item"
          :disabled="!menu.allowCopyCut"
          @click="handleInputCut"
        >
          <span>{{ t("ctxMenu.cut") }}</span>
        </button>
        <button
          type="button"
          class="mf-context-menu-item"
          :disabled="!menu.allowCopyCut"
          @click="handleInputCopy"
        >
          <span>{{ t("ctxMenu.copy") }}</span>
        </button>
        <button
          type="button"
          class="mf-context-menu-item"
          @click="handleInputPaste"
        >
          <span>{{ t("ctxMenu.paste") }}</span>
        </button>
        <div class="mf-context-menu-sep" />
        <button
          type="button"
          class="mf-context-menu-item"
          :disabled="!menu.hasValue"
          @click="handleInputSelectAll"
        >
          <span>{{ t("ctxMenu.selectAll") }}</span>
        </button>
      </template>

      <template v-else>
        <button
          v-if="menu.selectedText.trim().length > 0"
          type="button"
          class="mf-context-menu-item"
          @click="handleCopySelection"
        >
          <span>{{ t("ctxMenu.copy") }}</span>
        </button>
        <template v-if="menu.msg">
          <button
            type="button"
            class="mf-context-menu-item"
            @click="handleCopyMessage"
          >
            <span>{{ t("ctxMenu.copyMsg") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="handleReplyMessage"
          >
            <span>{{ t("ctxMenu.quoteReply") }}</span>
          </button>
          <button
            type="button"
            class="mf-context-menu-item"
            @click="handleTogglePin"
          >
            <span>{{ menu.msg.pinned ? t("ctxMenu.unpinMsg") : t("ctxMenu.pinMsg") }}</span>
          </button>
          <button
            v-if="store.activeTarget?.kind === 'requirement'"
            type="button"
            class="mf-context-menu-item"
            @click="handleForkTopic"
          >
            <span>{{ t("ctxMenu.forkTopic") }}</span>
          </button>
        </template>
      </template>
    </div>
  </Teleport>
</template>
