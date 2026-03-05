require("dotenv").config();

const TelegramBot = require("node-telegram-bot-api");
const { execSync } = require("child_process");
const https = require("https");

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const MODEL = process.env.MODEL || "anthropic/claude-haiku-4-5-20251001";
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean)
  .map(Number);

let COMMIT_HASH;
try {
  COMMIT_HASH = execSync("git rev-parse --short HEAD", { encoding: "utf-8" }).trim();
} catch {
  COMMIT_HASH = "unknown";
}

const DEFAULT_SYSTEM_PROMPT =
  "You are a helpful support assistant. Answer concisely and clearly.";

let systemPrompt = DEFAULT_SYSTEM_PROMPT;

// Track users currently editing the prompt: chatId -> { messageId }
const editingSessions = new Map();

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// ── /start — show commit hash ───────────────────────────────────────

bot.onText(/\/start/, async (msg) => {
  await bot.sendMessage(msg.chat.id, `Deployed commit: <code>${COMMIT_HASH}</code>`, {
    parse_mode: "HTML",
  });
});

// ── /command — view & edit system prompt ────────────────────────────

bot.onText(/\/command/, async (msg) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg.from.id)) return;

  await bot.sendMessage(
    chatId,
    `<b>Current system prompt:</b>\n<pre>${escapeHtml(systemPrompt)}</pre>`,
    {
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: "Edit system prompt", callback_data: "edit_prompt" }],
        ],
      },
    }
  );
});

bot.on("callback_query", async (query) => {
  const chatId = query.message.chat.id;
  const messageId = query.message.message_id;

  if (!isAdmin(query.from.id)) {
    return bot.answerCallbackQuery(query.id, { text: "Not authorized" });
  }

  if (query.data === "edit_prompt") {
    editingSessions.set(chatId, { messageId });

    await bot.editMessageText(
      `<b>Current system prompt:</b>\n<pre>${escapeHtml(systemPrompt)}</pre>\n\nSend a message with the new system prompt.`,
      {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "Cancel editing", callback_data: "cancel_edit" }],
          ],
        },
      }
    );
    await bot.answerCallbackQuery(query.id);
  }

  if (query.data === "cancel_edit") {
    editingSessions.delete(chatId);

    await bot.editMessageText(
      `<b>Current system prompt:</b>\n<pre>${escapeHtml(systemPrompt)}</pre>`,
      {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "HTML",
      }
    );
    await bot.answerCallbackQuery(query.id, { text: "Editing cancelled" });
  }
});

// ── message handler ─────────────────────────────────────────────────

bot.on("message", async (msg) => {
  if (msg.text && msg.text.startsWith("/")) return; // skip commands

  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) return;

  // If user is in an editing session, treat this message as the new prompt
  if (editingSessions.has(chatId)) {
    const { messageId } = editingSessions.get(chatId);
    const oldPrompt = systemPrompt;
    systemPrompt = msg.text;
    editingSessions.delete(chatId);

    await bot.editMessageText(
      `<b>Before:</b>\n<pre>${escapeHtml(oldPrompt)}</pre>\n\n<b>After:</b>\n<pre>${escapeHtml(systemPrompt)}</pre>`,
      {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "HTML",
      }
    );
    return;
  }

  const text = msg.text || msg.caption || "";
  if (!text) return;

  try {
    const reply = await callModel(text);
    await bot.sendMessage(chatId, reply, {
      reply_to_message_id: msg.message_id,
    });
  } catch (err) {
    console.error("OpenRouter error:", err);
    await bot.sendMessage(chatId, "Error generating response. Check logs.", {
      reply_to_message_id: msg.message_id,
    });
  }
});

// ── OpenRouter ──────────────────────────────────────────────────────

function callModel(userMessage) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
    });

    const req = https.request(
      {
        hostname: "openrouter.ai",
        path: "/api/v1/chat/completions",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(json.error);
            resolve(json.choices[0].message.content);
          } catch (e) {
            reject(e);
          }
        });
      }
    );

    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// ── helpers ─────────────────────────────────────────────────────────

function isAdmin(userId) {
  return ADMIN_IDS.includes(userId);
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

console.log(
  `Bot started. Admins: ${ADMIN_IDS.length ? ADMIN_IDS.join(", ") : "(none – set ADMIN_IDS)"}`
);
