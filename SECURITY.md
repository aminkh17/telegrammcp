# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/aminkh17/telegrammcp/security/advisories/new).
Do not open a public issue for security problems.

Reports are especially welcome for:

- reading or sending outside the chat allowlist,
- sending a message, photo, or document without the user's approval,
- uploading different bytes than the file shown in the approval prompt,
- leaking session data, API credentials, or message content.

## Sending and file uploads

Sending is disabled by default. With `allowSending: true`, every send is split into
three steps: a short-lived draft, an approval prompt rendered by the MCP client, and
a send of that exact draft. The AI agent cannot answer the prompt, and a generic
client without form elicitation cannot send at all.

- Every upload is copied into `data/outbox/<draftId>/` (directory mode `0700`, file
  mode `0600`) before the approval prompt appears. TDLib uploads that staged copy,
  not the original path, so editing or replacing the original file after approval
  cannot change the bytes that are sent.
- Staged files are deleted after a successful send, a decline, a draft expiry
  (15 minutes), and on daemon startup and shutdown. Leftovers from a crash are
  removed after one hour.
- Photos must be JPEG, PNG, or WebP, verified by magic bytes rather than extension,
  and at most 10 MB. Documents are capped at `maxUploadBytes` (50 MB by default).
- The approval prompt shows the target chat, file name, size, MIME type, canonical
  path, and caption. Check the path: the agent can request any file your user can
  read and stage it, including files outside this project.
- If TDLib does not confirm a send within 5 minutes the tool reports it as
  unconfirmed. The message may still arrive. Drafts are single-use, so retrying
  cannot send the same draft twice, but check the chat before sending again.
- Local same-user access bypasses the approval gate. Any process running as your
  user can connect to the daemon socket and ask it to prepare and send a draft.
  The approval flow protects you from the AI agent, not from malicious software
  already running as you.

## Protecting your own data

This server runs locally with access to your Telegram account. Never commit or share
`config.json`, the `data/` directory (your Telegram session), or your API credentials.
They are gitignored by default.
