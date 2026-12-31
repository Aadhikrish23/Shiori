# AI service on the home server (Debian 13)

A small service of its own on 127.0.0.1:8102. It has **no login**: never put it behind Tailscale serve or a public address.
With `AI_PROVIDER=openai`, the sender, subject and body of mail are sent to OpenAI.

## Install
1. Check the port is free (`ss -ltn | grep 8102` prints nothing) and get the venv module: `sudo apt install python3-venv`.
2. Copy `app/`, `requirements.txt`, `.env.example` and `deploy/` from `AI-Services` into `~/shiori-ai`.
3. ```sh
   cd ~/shiori-ai
   python3 -m venv venv
   venv/bin/pip install -r requirements.txt
   ```
4. Settings. Type the key in the editor, not on a command line (it would stay in the shell history):
   ```sh
   umask 077
   cp .env.example .env
   nano .env
   ```
   Set `AI_PROVIDER=openai`, `OPENAI_API_KEY` and `OPENAI_MODEL=gpt-5.4-nano`.
5. ```sh
   mkdir -p ~/.config/systemd/user
   cp deploy/shiori-ai.service ~/.config/systemd/user/
   sudo loginctl enable-linger "$USER"
   systemctl --user daemon-reload && systemctl --user enable --now shiori-ai
   curl http://127.0.0.1:8102/
   ```
6. In Hina set Shiori's `AI_SERVICE_URL` to `http://127.0.0.1:8102`.

## Look after it
- `systemctl --user status shiori-ai` shows its memory (limit 300 MB).
- `journalctl --user -u shiori-ai -n 50` shows errors.
- `reports/` gets one small file per start; delete old ones when you like.
- Update: copy the new files over, run `venv/bin/pip install -r requirements.txt`, then `systemctl --user restart shiori-ai`.
