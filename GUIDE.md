# Support Assistant Bot

A Telegram bot that generates AI responses using a configurable model via OpenRouter.

## Setup

1. Copy `.env.example` to `.env` and fill in the values
2. `npm install`
3. `npm start`

## Environment Variables

| Variable | Description |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Telegram bot token from @BotFather |
| `OPENROUTER_API_KEY` | API key from openrouter.ai |
| `ADMIN_IDS` | Comma-separated Telegram user IDs allowed to use the bot |
| `MODEL` | OpenRouter model ID (default: `anthropic/claude-haiku-4-5-20251001`) |

## Commands

- `/start` — Show usage guide and deployed commit hash
- `/p` — View and edit the system prompt (inline button to edit)

## Usage

Send any text message to the bot and it will respond using the configured AI model and system prompt.

If you reply to the bot's message, the conversation chain is included as context.

Only users listed in `ADMIN_IDS` can interact with the bot. All other messages are ignored.
