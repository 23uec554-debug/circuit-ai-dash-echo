# Circuit AI × Dash Echo — Smart Glasses Companion Prototype

A mobile-friendly Flask prototype demonstrating **Circuit AI** designed for **Dash Glasses** using Groq's multimodal Vision AI, Text AI, and Voice AI endpoints.

## Dash Glasses Alignment & Features

- **Wake-Word (`"Hey Echo"`)**: Continuous browser wake-word listener (`SpeechRecognition`), one-click `"Hey Echo"` simulator, and noise-canceled voice clip recording (`/api/transcribe` via Groq Whisper).
- **Inputs (Hardware-Aligned)**:
  - **Voice input**: Noise-canceling microphone constraints (`noiseSuppression`, `echoCancellation`) and text fallback.
  - **Still-camera input (no live video streaming)**: Single-frame camera snapshot mode that immediately stops all camera tracks after capturing one still frame, plus drag-and-drop / file upload (PNG, JPG, WEBP up to 10 MB).
- **Outputs**:
  - **Open-ear speakers**: Dedicated concise `spoken_summary` generated alongside the full technical breakdown and spoken aloud automatically (toggleable) via Web Speech synthesis.
  - **Phone / Laptop companion actions**: `"Hey Echo"` AI router (`/api/echo`) triggers actionable companion outputs — `.ics` calendar reminders (`/api/reminder.ics`), `mailto:` email drafts, and downloadable Markdown lab notes.
- **Product Imagery**: Custom Dash Glasses hero and open-ear workflow visuals in `static/images/` created using the Dash Glasses product reference (`static/images/dash_glasses_spec.png`).

## Important Scope Note

This is a standalone web prototype modeling the **Dash Glasses SDK & AI Platform** workflow (wake-word `"Hey Echo"`, noise-canceling voice input, single-frame still capture without live video streaming, open-ear audio output, and companion phone/laptop actions). **Direct compilation with the Dash Glasses SDK and deployment to live customers are out of scope for this assignment.**

Educational assistance only. Always verify component values and circuit connections before building, powering, or modifying hardware.

## Run on Windows (PowerShell)

1. Install Python 3.10 or newer.
2. Open PowerShell in the project folder (`btp`).
3. Create and activate a virtual environment:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
```

If script execution is blocked in PowerShell:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

4. Install dependencies:

```powershell
pip install -r requirements.txt
```

5. Create your environment file:

```powershell
Copy-Item .env.example .env
```

6. Open `.env` and replace `add_your_new_groq_key_here` with your own `GROQ_API_KEY`. Keep `.env` private and never commit it.

7. Start the server:

```powershell
python app.py
```

8. Open `http://127.0.0.1:5000` in Chrome or Edge (recommended for `"Hey Echo"` Web Speech API support).

## Configuration (Groq OpenAI-Compatible API)

- `GROQ_API_KEY`: Required for live Vision, Text, and Whisper Voice AI calls.
- `GROQ_MODEL`: Defaults to `qwen/qwen3.8-27b` (vision-capable model on Groq).
- `GROQ_TEXT_MODEL`: Optional override for `/api/ask` and `/api/echo` (defaults to `GROQ_MODEL`).
- `GROQ_WHISPER_MODEL`: Defaults to `whisper-large-v3-turbo` for `/api/transcribe`.
- `PORT`: Defaults to `5000`.

## Deploy on Render (HTTPS Required for Mic & Camera)

This repository includes `render.yaml`, `Procfile`, and `gunicorn` in `requirements.txt`.

1. Push this folder to a GitHub repository (`.gitignore` already excludes `.env` and `.venv/`).
2. In Render (`https://render.com`), choose **New + → Blueprint** (uses `render.yaml`) or **New + → Web Service** with:
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `gunicorn app:app --bind 0.0.0.0:$PORT --timeout 120 --workers 2`
3. Set `GROQ_API_KEY` in Render's **Environment** settings and deploy.

## Project Structure

```text
btp/
├── app.py
├── requirements.txt
├── Procfile
├── render.yaml
├── .env.example
├── .gitignore
├── README.md
├── templates/
│   └── index.html
└── static/
    ├── app.js
    ├── style.css
    └── images/
        ├── dash_echo_hero.jpg
        ├── dash_echo_workflow.jpg
        └── dash_glasses_spec.png
```
