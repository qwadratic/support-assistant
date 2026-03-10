require("dotenv").config();

const fs = require("fs");
const path = require("path");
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
  COMMIT_HASH = execSync("git rev-parse --short HEAD", {
    encoding: "utf-8",
  }).trim();
} catch {
  COMMIT_HASH = "unknown";
}

let GUIDE;
try {
  GUIDE = fs.readFileSync(path.join(__dirname, "GUIDE.md"), "utf-8");
} catch {
  GUIDE = "No guide available.";
}

const DEFAULT_SYSTEM_PROMPT =
  "You are a helpful support assistant. Answer concisely and clearly.";

let systemPrompt = DEFAULT_SYSTEM_PROMPT;

// Track users currently editing the prompt: chatId -> { messageId }
const editingSessions = new Map();

// Track chats currently processing a request (mutex)
const processing = new Set();

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// ── /start — show guide and commit hash ─────────────────────────────

bot.onText(/\/start$/, async (msg) => {
  const text = `${GUIDE}\n\n_Deployed commit:_ \`${COMMIT_HASH}\``;
  await bot.sendMessage(msg.chat.id, text, { parse_mode: "Markdown" });
});

// ── /p — view & edit system prompt ──────────────────────────────────

bot.onText(/\/p$/, async (msg) => {
  const chatId = msg.chat.id;
  if (!isAdmin(msg.from.id)) return;

  await bot.sendMessage(
    chatId,
    `*Current system prompt:*\n\`\`\`\n${systemPrompt}\n\`\`\``,
    {
      parse_mode: "Markdown",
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
      `*Current system prompt:*\n\`\`\`\n${systemPrompt}\n\`\`\`\n\nSend a message with the new system prompt.`,
      {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "Markdown",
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
      `*Current system prompt:*\n\`\`\`\n${systemPrompt}\n\`\`\``,
      {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "Markdown",
      }
    );
    await bot.answerCallbackQuery(query.id, { text: "Editing cancelled" });
  }
});

// ── message handler ─────────────────────────────────────────────────

bot.on("message", async (msg) => {
  if (msg.text && msg.text.startsWith("/")) return;

  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) return;

  // Handle editing session (not subject to processing mutex)
  if (editingSessions.has(chatId)) {
    const { messageId } = editingSessions.get(chatId);
    const oldPrompt = systemPrompt;
    systemPrompt = msg.text;
    editingSessions.delete(chatId);

    await bot.editMessageText(
      `*Before:*\n\`\`\`\n${oldPrompt}\n\`\`\`\n\n*After:*\n\`\`\`\n${systemPrompt}\n\`\`\``,
      {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "Markdown",
      }
    );
    return;
  }

  // Mutex: ignore if this chat is already processing
  if (processing.has(chatId)) return;

  const text = msg.text || msg.caption || "";
  if (!text) return;

  processing.add(chatId);
  try {
    // Build conversation chain from reply thread
    const messages = await buildMessageChain(msg);
    const reply = await callModel(messages);
    await bot.sendMessage(chatId, reply, {
      parse_mode: "Markdown",
      reply_to_message_id: msg.message_id,
    });
  } catch (err) {
    console.error("OpenRouter error:", err);
    await bot.sendMessage(chatId, "Error generating response. Check logs.", {
      reply_to_message_id: msg.message_id,
    });
  } finally {
    processing.delete(chatId);
  }
});

// ── conversation chain ──────────────────────────────────────────────

async function buildMessageChain(msg) {
  const chain = [];
  let current = msg;

  while (current) {
    const content = current.text || current.caption || "";
    if (content) {
      const role = current.from && current.from.is_bot ? "assistant" : "user";
      chain.unshift({ role, content });
    }

    if (current.reply_to_message) {
      current = current.reply_to_message;
    } else {
      break;
    }
  }

  return chain;
}

// ── OpenRouter ──────────────────────────────────────────────────────

function callModel(conversationMessages) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        ...conversationMessages,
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

console.log(
  `Bot started. Admins: ${ADMIN_IDS.length ? ADMIN_IDS.join(", ") : "(none – set ADMIN_IDS)"}`
);
