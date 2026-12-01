const $ = id => document.getElementById(id);

let currentFile = null;
let currentSource = "upload";
let currentAnalysis = "";
let currentSpokenBrief = "";
let cameraStream = null;
let wakeListener = null;
let wakeListeningActive = false;
let wakeArmed = false;
let wakeArmTimer = null;
let mediaRecorder = null;
let recordedChunks = [];

function toast(msg) {
  $("toast").textContent = msg;
  $("toast").classList.add("show");
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3400);
}

function playEchoChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.08);
      gain.gain.setValueAtTime(0.08, now + i * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.17);
    });
  } catch {
    // Audio chime is optional if blocked by browser autoplay policy.
  }
}

function speakOpenEar(text, force = false) {
  if (!text) return;
  if (!force && !$("autoSpeak").checked) return;
  if (!("speechSynthesis" in window)) {
    if (force) toast("Open-ear speech synthesis is not supported in this browser.");
    return;
  }
  speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 0.98;
  utter.onstart = () => $("stopSpeech").classList.remove("hide");
  utter.onend = () => $("stopSpeech").classList.add("hide");
  utter.onerror = () => $("stopSpeech").classList.add("hide");
  speechSynthesis.speak(utter);
}

$("stopSpeech").onclick = () => {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  $("stopSpeech").classList.add("hide");
};

function setEchoState(mode, label) {
  const pill = $("echoState");
  pill.className = `pill ${mode}`;
  pill.textContent = label;
}

function safeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/^(\d+\.\s.+)$/gm, "<h3>$1</h3>")
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
}

function chooseFile(file, source = "upload") {
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    return toast("Choose a PNG, JPG, or WEBP still image.");
  }
  if (file.size > 10 * 1024 * 1024) {
    return toast("Still image must be under 10 MB.");
  }
  currentFile = file;
  currentSource = source;
  $("preview").src = URL.createObjectURL(file);
  $("filename").textContent = file.name;
  $("filesize").textContent = `${(file.size / 1048576).toFixed(2)} MB · ${source === "still_camera" ? "Still Camera" : "Uploaded"}`;
  $("drop").classList.add("hide");
  $("previewbox").classList.remove("hide");
  $("analyze").disabled = false;
  $("results").classList.add("hide");
}

$("browse").onclick = () => $("file").click();
$("file").onchange = e => chooseFile(e.target.files[0], "upload");
$("remove").onclick = () => {
  currentFile = null;
  $("file").value = "";
  $("previewbox").classList.add("hide");
  $("drop").classList.remove("hide");
  $("analyze").disabled = true;
};

["dragover", "dragenter"].forEach(ev =>
  $("drop").addEventListener(ev, e => {
    e.preventDefault();
    $("drop").classList.add("drag");
  })
);
["dragleave", "drop"].forEach(ev =>
  $("drop").addEventListener(ev, e => {
    e.preventDefault();
    $("drop").classList.remove("drag");
  })
);
$("drop").ondrop = e => chooseFile(e.dataTransfer.files[0], "upload");

// Still-frame camera capture (explicitly shuts down stream after 1 still frame)
function stopCameraStream() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }
  $("video").srcObject = null;
  $("cameraBox").classList.add("hide");
}

$("openCameraBtn").onclick = async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return toast("Camera capture is unavailable here; upload a still image instead.");
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
    $("video").srcObject = cameraStream;
    $("cameraBox").classList.remove("hide");
    $("drop").classList.add("hide");
  } catch {
    toast("Camera permission denied or no camera found.");
  }
};

$("closeCameraBtn").onclick = () => {
  stopCameraStream();
  if (!currentFile) $("drop").classList.remove("hide");
};

$("snapBtn").onclick = () => {
  const video = $("video");
  if (!video.videoWidth) return toast("Camera frame not ready yet.");
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  playEchoChime();
  canvas.toBlob(blob => {
    stopCameraStream();
    if (!blob) return toast("Could not capture still frame.");
    const snapFile = new File([blob], `dash-still-${Date.now()}.jpg`, { type: "image/jpeg" });
    chooseFile(snapFile, "still_camera");
    toast("Captured 1 still frame. Camera stream stopped.");
  }, "image/jpeg", 0.92);
};

async function runVisionAnalysis(focusPrompt = "") {
  if (!currentFile) {
    toast("Capture or upload a still circuit image first.");
    return false;
  }
  const btn = $("analyze");
  btn.disabled = true;
  btn.textContent = "Analyzing still image…";
  const fd = new FormData();
  fd.append("image", currentFile);
  fd.append("source", currentSource);
  if (focusPrompt) fd.append("prompt", focusPrompt);

  try {
    const res = await fetch("/api/analyze", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "Vision analysis failed.");
    currentAnalysis = data.analysis;
    currentSpokenBrief = data.spoken_summary || "";
    $("analysis").innerHTML = safeHtml(currentAnalysis);
    $("model").textContent = `MODEL · ${data.model} · ${data.capture_source === "still_camera" ? "STILL CAMERA" : "UPLOAD"}`;
    if (currentSpokenBrief) {
      $("spokenSummary").textContent = currentSpokenBrief;
      $("spokenCard").classList.remove("hide");
      speakOpenEar(currentSpokenBrief);
    } else {
      $("spokenCard").classList.add("hide");
    }
    $("results").classList.remove("hide");
    $("results").scrollIntoView({ behavior: "smooth" });
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  } finally {
    btn.disabled = !currentFile;
    btn.innerHTML = "Analyze still image with Vision AI <b>↗</b>";
  }
}

$("analyze").onclick = () => runVisionAnalysis("");
$("readBrief").onclick = () => speakOpenEar(currentSpokenBrief || currentAnalysis, true);
$("read").onclick = () => speakOpenEar(currentAnalysis, true);

async function askFollowUp() {
  const q = $("question").value.trim();
  if (!q) return;
  if (!currentAnalysis) return toast("Analyze a still circuit image first.");
  $("ask").disabled = true;
  $("answer").classList.remove("hide");
  $("answer").textContent = "Thinking…";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: q, analysis: currentAnalysis }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "Follow-up failed.");
    $("answer").textContent = data.answer;
    $("question").value = "";
    if (data.spoken_summary) speakOpenEar(data.spoken_summary);
  } catch (err) {
    $("answer").textContent = err.message;
  } finally {
    $("ask").disabled = false;
  }
}

$("ask").onclick = askFollowUp;
$("question").onkeydown = e => { if (e.key === "Enter") askFollowUp(); };

$("voice").onclick = () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return toast("Speech recognition unavailable in this browser. Type or use Voice Clip.");
  const rec = new SR();
  rec.lang = "en-US";
  rec.onstart = () => toast("Noise-canceled mic active… ask your circuit question.");
  rec.onresult = e => {
    $("question").value = e.results[0][0].transcript;
    askFollowUp();
  };
  rec.onerror = () => toast("Could not capture speech. Try again or type.");
  rec.start();
};

// Companion Device Actions (Phone / Laptop)
function clearEmptyActions() {
  const empty = $("actionList").querySelector(".empty-actions");
  if (empty) empty.remove();
}

function downloadTextFile(filename, content, mime = "text/markdown") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function addCompanionAction(action, params, fallbackText) {
  clearEmptyActions();
  const card = document.createElement("div");
  card.className = "panel action-card";

  const meta = document.createElement("div");
  meta.className = "action-meta";
  const btns = document.createElement("div");
  btns.className = "action-btns";

  if (action === "set_reminder") {
    const title = params.title || "Circuit AI Study Reminder";
    const dueLabel = params.due_label || "In 30 minutes";
    const minutes = Number.isFinite(Number(params.minutes_from_now)) && Number(params.minutes_from_now) > 0
      ? Number(params.minutes_from_now)
      : 30;
    const notes = params.notes || fallbackText || "Created from Dash Echo.";

    meta.innerHTML = `<label>REMINDER SCHEDULED · ${dueLabel.toUpperCase()}</label><h4></h4><p></p>`;
    meta.querySelector("h4").textContent = title;
    meta.querySelector("p").textContent = notes;

    const icsUrl = `/api/reminder.ics?title=${encodeURIComponent(title)}&notes=${encodeURIComponent(notes)}&minutes=${encodeURIComponent(minutes)}`;
    const dl = document.createElement("a");
    dl.className = "secondary";
    dl.href = icsUrl;
    dl.download = "dash-echo-reminder.ics";
    dl.textContent = "📅 Add to Calendar (.ics)";
    btns.appendChild(dl);

    if (minutes <= 120) {
      setTimeout(() => {
        toast(`⏰ Dash Echo Reminder: ${title}`);
        speakOpenEar(`Reminder: ${title}`);
      }, Math.min(minutes, 120) * 60 * 1000);
    }
  } else if (action === "send_email") {
    const subject = params.subject || "Circuit AI Summary from Dash Echo";
    const body = params.body || currentAnalysis || fallbackText || "";
    const recipient = params.recipient || "(choose recipient in mail app)";
    const mailtoUrl = params.mailto_url || `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

    meta.innerHTML = `<label>EMAIL DRAFT · TO: ${recipient}</label><h4></h4><p></p>`;
    meta.querySelector("h4").textContent = subject;
    meta.querySelector("p").textContent = body.slice(0, 260) + (body.length > 260 ? "…" : "");

    const openMail = document.createElement("a");
    openMail.className = "secondary";
    openMail.href = mailtoUrl;
    openMail.textContent = "✉ Open in Mail App";
    btns.appendChild(openMail);

    const copyBtn = document.createElement("button");
    copyBtn.className = "secondary";
    copyBtn.textContent = "Copy Email";
    copyBtn.onclick = () => navigator.clipboard?.writeText(`Subject: ${subject}\n\n${body}`).then(() => toast("Email copied."));
    btns.appendChild(copyBtn);
  } else if (action === "save_note") {
    const title = params.title || "circuit-lab-note";
    const content = params.content || currentAnalysis || fallbackText || "";
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "circuit-note";

    meta.innerHTML = `<label>LAB NOTE READY</label><h4></h4><p></p>`;
    meta.querySelector("h4").textContent = title;
    meta.querySelector("p").textContent = content.slice(0, 260) + (content.length > 260 ? "…" : "");

    const saveBtn = document.createElement("button");
    saveBtn.className = "secondary";
    saveBtn.textContent = "↓ Download .md";
    saveBtn.onclick = () => downloadTextFile(`${slug}.md`, `# ${title}\n\n${content}\n`);
    btns.appendChild(saveBtn);
  }

  card.appendChild(meta);
  card.appendChild(btns);
  $("actionList").prepend(card);
}

// Wake-word "Hey Echo" & Command Execution
async function runEchoCommand(rawText) {
  const cleaned = rawText.replace(/^\s*hey\s+echo[,:!\s]*/i, "").trim();
  if (!cleaned) {
    setEchoState("listening", "● ECHO LISTENING…");
    playEchoChime();
    speakOpenEar("I'm listening.", true);
    return;
  }

  $("echoInput").value = cleaned;
  $("echoSend").disabled = true;
  $("echoTranscript").classList.remove("hide");
  $("echoTranscript").innerHTML = `<strong>Echo heard:</strong> “${cleaned.replace(/</g, "&lt;")}” — routing with Dash AI…`;

  try {
    const res = await fetch("/api/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: cleaned,
        analysis: currentAnalysis,
        has_image: Boolean(currentFile),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "Dash Echo AI failed.");

    $("echoTranscript").innerHTML = `<strong>Dash Echo (${data.action}):</strong> ${data.display_reply.replace(/</g, "&lt;")}`;

    if (data.action === "analyze_image") {
      if (data.spoken_reply) speakOpenEar(data.spoken_reply);
      await runVisionAnalysis(data.params?.focus || cleaned);
    } else if (data.action === "answer_question" && currentAnalysis) {
      $("question").value = data.params?.question || cleaned;
      await askFollowUp();
    } else if (["set_reminder", "send_email", "save_note"].includes(data.action)) {
      addCompanionAction(data.action, data.params || {}, data.display_reply);
      speakOpenEar(data.spoken_reply);
      $("companion-actions").scrollIntoView({ behavior: "smooth" });
    } else {
      speakOpenEar(data.spoken_reply);
    }
  } catch (err) {
    $("echoTranscript").textContent = err.message;
    toast(err.message);
  } finally {
    $("echoSend").disabled = false;
    setEchoState(wakeListeningActive ? "armed" : "idle", wakeListeningActive ? "● WAITING FOR “HEY ECHO”" : "● IDLE · SAY “HEY ECHO”");
  }
}

$("echoSend").onclick = () => runEchoCommand($("echoInput").value);
$("echoInput").onkeydown = e => { if (e.key === "Enter") runEchoCommand($("echoInput").value); };

document.querySelectorAll(".chip").forEach(btn => {
  btn.onclick = () => {
    playEchoChime();
    runEchoCommand(btn.dataset.cmd || btn.textContent);
  };
});

$("simulateWake").onclick = () => {
  playEchoChime();
  setEchoState("listening", "● ECHO ACTIVE — TYPE OR SPEAK");
  $("echoInput").focus();
  toast("“Hey Echo” activated! Speak or type your request.");
};

$("wakeToggle").onclick = () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    return toast("Continuous wake-word requires Chrome/Edge SpeechRecognition. Use Simulate 'Hey Echo' or Voice Clip.");
  }
  if (wakeListeningActive) {
    wakeListeningActive = false;
    wakeArmed = false;
    clearTimeout(wakeArmTimer);
    if (wakeListener) wakeListener.stop();
    $("wakeToggle").classList.remove("active");
    $("wakeToggle").textContent = "🎙 Start “Hey Echo” Listener";
    setEchoState("idle", "● IDLE · SAY “HEY ECHO”");
    return;
  }

  wakeListener = new SR();
  wakeListener.lang = "en-US";
  wakeListener.continuous = true;
  wakeListener.interimResults = false;

  wakeListener.onresult = event => {
    const latest = event.results[event.results.length - 1][0].transcript.trim();
    if (!latest) return;
    const match = latest.match(/hey\s+echo\b[,:!\s]*(.*)/i);
    if (match) {
      playEchoChime();
      const trailing = (match[1] || "").trim();
      if (trailing) {
        wakeArmed = false;
        clearTimeout(wakeArmTimer);
        setEchoState("listening", "● ECHO PROCESSING…");
        runEchoCommand(trailing);
      } else {
        wakeArmed = true;
        setEchoState("listening", "● ECHO LISTENING… SPEAK NOW");
        clearTimeout(wakeArmTimer);
        wakeArmTimer = setTimeout(() => {
          wakeArmed = false;
          if (wakeListeningActive) setEchoState("armed", "● WAITING FOR “HEY ECHO”");
        }, 9000);
      }
    } else if (wakeArmed) {
      wakeArmed = false;
      clearTimeout(wakeArmTimer);
      setEchoState("listening", "● ECHO PROCESSING…");
      runEchoCommand(latest);
    }
  };

  wakeListener.onerror = () => {
    if (wakeListeningActive) toast("Mic paused or blocked. Check microphone permissions.");
  };
  wakeListener.onend = () => {
    if (wakeListeningActive) {
      try { wakeListener.start(); } catch { /* ignore restart race */ }
    }
  };

  try {
    wakeListener.start();
    wakeListeningActive = true;
    $("wakeToggle").classList.add("active");
    $("wakeToggle").textContent = "■ Stop “Hey Echo” Listener";
    setEchoState("armed", "● WAITING FOR “HEY ECHO”");
    toast("Listening for wake-word “Hey Echo”…");
  } catch {
    toast("Could not start microphone listener.");
  }
};

// Noise-canceled audio clip recording -> Groq Whisper /api/transcribe
$("recordClip").onclick = async () => {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    mediaRecorder.stop();
    $("recordClip").textContent = "● Voice Clip";
    $("recordClip").classList.remove("active");
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return toast("Microphone recording is unavailable in this browser.");
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: true },
    });
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recordedChunks.push(e.data); };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recordedChunks, { type: "audio/webm" });
      const fd = new FormData();
      fd.append("audio", blob, "echo-voice.webm");
      toast("Transcribing with Groq Whisper…");
      try {
        const res = await fetch("/api/transcribe", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw Error(data.error || "Transcription failed.");
        if (data.text) {
          playEchoChime();
          runEchoCommand(data.text);
        } else {
          toast("No speech detected in clip.");
        }
      } catch (err) {
        toast(err.message);
      }
    };
    mediaRecorder.start();
    $("recordClip").textContent = "■ Stop Clip";
    $("recordClip").classList.add("active");
    setEchoState("listening", "● RECORDING VOICE CLIP…");
  } catch {
    toast("Microphone access denied.");
  }
};

// Quick companion action buttons
$("quickRemind").onclick = () => {
  const title = currentAnalysis ? "Review Circuit AI schematic & test bench" : "Electronics lab circuit check";
  addCompanionAction("set_reminder", {
    title,
    due_label: "In 30 minutes",
    minutes_from_now: 30,
    notes: currentSpokenBrief || "Reminder created from Dash Echo companion.",
  });
  toast("Reminder created with .ics calendar download.");
};

$("quickEmail").onclick = () => {
  if (!currentAnalysis) return toast("Analyze a circuit image first or ask Echo to draft an email.");
  addCompanionAction("send_email", {
    subject: "Circuit AI Breakdown (via Dash Echo)",
    body: currentAnalysis,
  });
  toast("Email draft ready for your mail app.");
};

$("quickNote").onclick = () => {
  if (!currentAnalysis) return toast("Analyze a circuit image first to export lab notes.");
  addCompanionAction("save_note", {
    title: "Circuit AI Lab Notes",
    content: currentAnalysis,
  });
  toast("Lab note ready to download as Markdown.");
};
