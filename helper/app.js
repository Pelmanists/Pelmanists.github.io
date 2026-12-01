/* Helper web client: talks to Rasa's REST channel, adds speech in and out. */
(function () {
  "use strict";

  // nginx proxies /api -> rasa:5005. For local dev without Docker use
  // index.html?api=http://localhost:5005
  // On GitHub Pages (pelmanists.github.io/helper) there is no backend, so the
  // page talks to the hosted server instead (its nginx allows this origin).
  const HOSTED_API = "https://34-82-46-173.sslip.io/api";
  const params = new URLSearchParams(location.search);
  const defaultApi = location.hostname.endsWith("github.io") ? HOSTED_API : "/api";
  const API = (params.get("api") || defaultApi).replace(/\/$/, "");
  const WEBHOOK = API + "/webhooks/rest/webhook";

  const $ = (id) => document.getElementById(id);
  const log = $("log");
  const typing = $("typing");
  const heard = $("heard");
  const micBtn = $("mic-btn");
  const micLabel = $("mic-label");
  const input = $("type-input");
  const sendBtn = $("send-btn");

  // ---- small safe storage helpers (storage may be blocked) ---------------
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  };

  function newSenderId() {
    const rnd = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : String(Date.now()) + Math.random().toString(16).slice(2);
    return "helper-" + rnd;
  }
  // The sender id is what ties a browser to its saved reminders.
  let sender = store.get("helper_sender");
  if (!sender) { sender = newSenderId(); store.set("helper_sender", sender); }

  // ---- display settings ----------------------------------------------------
  // On phones the settings collapse behind one button so the sticky header stays short.
  const settingsToggle = $("settings-toggle");
  const topbar = settingsToggle.closest(".topbar");
  function setSettingsOpen(open) {
    topbar.classList.toggle("settings-open", open);
    settingsToggle.setAttribute("aria-expanded", String(open));
  }
  settingsToggle.addEventListener("click", () =>
    setSettingsOpen(settingsToggle.getAttribute("aria-expanded") !== "true"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && topbar.classList.contains("settings-open")) {
      setSettingsOpen(false);
      settingsToggle.focus();
    }
  });

  const scales = [1, 1.2, 1.4, 1.65];
  const clampScale = (i) => Math.min(scales.length - 1, Math.max(0, i || 0));
  let scaleIdx = clampScale(Number(store.get("helper_scale")));
  function applyScale() {
    document.documentElement.style.setProperty("--scale", scales[scaleIdx]);
    const sizeNote = ". Current size " + (scaleIdx + 1) + " of " + scales.length;
    $("text-size-btn").setAttribute("aria-label", "Bigger text" + sizeNote);
    $("text-smaller-btn").setAttribute("aria-label", "Smaller text" + sizeNote);
    $("text-size-btn").disabled = scaleIdx === scales.length - 1;
    $("text-smaller-btn").disabled = scaleIdx === 0;
  }
  function changeScale(step) {
    scaleIdx = clampScale(scaleIdx + step);
    store.set("helper_scale", String(scaleIdx));
    applyScale();
  }
  $("text-size-btn").addEventListener("click", () => changeScale(1));
  $("text-smaller-btn").addEventListener("click", () => changeScale(-1));
  applyScale();

  let highContrast = store.get("helper_contrast") === "1";
  function applyContrast() {
    if (highContrast) document.documentElement.setAttribute("data-contrast", "high");
    else document.documentElement.removeAttribute("data-contrast");
    $("contrast-btn").setAttribute("aria-pressed", String(highContrast));
  }
  $("contrast-btn").addEventListener("click", () => {
    highContrast = !highContrast;
    store.set("helper_contrast", highContrast ? "1" : "0");
    applyContrast();
  });
  applyContrast();

  // ---- speech out (text to speech) ------------------------------------------
  const synth = window.speechSynthesis;
  let speakOn = store.get("helper_speak") !== "0" && !!synth;
  let lastSpoken = [];
  const NORMAL_RATE = 0.9;
  const SLOW_RATE = 0.72;

  function applySpeak() {
    $("speak-btn").setAttribute("aria-pressed", String(speakOn));
    $("repeat-btn").disabled = !synth;
  }
  $("speak-btn").addEventListener("click", () => {
    speakOn = !speakOn;
    store.set("helper_speak", speakOn ? "1" : "0");
    if (!speakOn && synth) synth.cancel();
    applySpeak();
  });
  applySpeak();

  function cleanForSpeech(text) {
    return text.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, "")
      .replace(/\s+/g, " ").trim();
  }

  // For voice users the buttons are invisible, so say the choices out loud.
  function choicesSentence(buttons) {
    const titles = buttons.map((b) => cleanForSpeech(b.title)).filter(Boolean);
    if (!titles.length) return "";
    if (titles.length === 1) return "You can say: " + titles[0] + ".";
    return "You can say: " + titles.slice(0, -1).join(", ") + ", or " + titles[titles.length - 1] + ".";
  }

  /** Speak items in order; onDone runs after the last one (or right away). */
  function speak(items, { force = false, onDone = null } = {}) {
    if (!synth || (!speakOn && !force) || !items.length) {
      if (onDone) onDone();
      return;
    }
    synth.cancel();
    items.forEach(({ text, slow }, i) => {
      const u = new SpeechSynthesisUtterance(cleanForSpeech(text));
      u.lang = "en-US";
      u.rate = slow ? SLOW_RATE : NORMAL_RATE;
      if (i === items.length - 1 && onDone) {
        u.onend = onDone;
        u.onerror = onDone;
      }
      synth.speak(u);
    });
  }
  $("repeat-btn").addEventListener("click", () => speak(lastSpoken, { force: true }));

  // ---- hands-free: listen again automatically after Helper asks something --
  let handsFree = store.get("helper_handsfree") === "1";
  function applyHandsFree() {
    $("handsfree-btn").setAttribute("aria-pressed", String(handsFree));
  }
  $("handsfree-btn").addEventListener("click", () => {
    handsFree = !handsFree;
    store.set("helper_handsfree", handsFree ? "1" : "0");
    applyHandsFree();
    if (!handsFree && listening && recognizer) recognizer.abort();
  });
  applyHandsFree();

  // ---- rendering --------------------------------------------------------------
  function scrollToEnd() {
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  }

  function addUser(text) {
    const li = document.createElement("li");
    li.className = "msg user";
    li.innerHTML = '<span class="who">You</span>';
    const p = document.createElement("p");
    p.textContent = text;
    li.appendChild(p);
    log.appendChild(li);
    scrollToEnd();
  }

  function disableOldChoices() {
    log.querySelectorAll(".choice-btn").forEach((b) => {
      b.disabled = true;
      b.dataset.retired = "1";
    });
  }

  function makeChoices(buttons, onPick) {
    const wrap = document.createElement("div");
    wrap.className = "choices";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "Choices");
    buttons.forEach((b) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice-btn";
      btn.textContent = b.title;
      btn.addEventListener("click", () => onPick(b));
      wrap.appendChild(btn);
    });
    return wrap;
  }

  function addBot(msg) {
    const li = document.createElement("li");
    li.className = "msg bot";
    li.innerHTML = '<span class="who">Helper</span>';
    if (msg.text) {
      msg.text.split(/\n+/).forEach((line) => {
        const p = document.createElement("p");
        p.textContent = line;
        li.appendChild(p);
      });
    }
    if (msg.image) {
      const img = document.createElement("img");
      img.className = "photo";
      // Actions send "/img/x.svg"; resolve it next to this page so it also
      // works under a sub-path such as pelmanists.github.io/helper/.
      img.src = msg.image.replace(/^\/(?=img\/)/, "");
      img.alt = "A photo of someone in your family";
      li.appendChild(img);
    }
    if (Array.isArray(msg.buttons) && msg.buttons.length) {
      li.appendChild(makeChoices(msg.buttons, (b) => {
        lastInputWasChoice = true;
        send(b.payload, b.title);
      }));
    }
    log.appendChild(li);
    return li;
  }

  function addAlertCard(data) {
    const li = document.createElement("li");
    li.className = "alert-card"; // announced by the log's aria-live region
    const h = document.createElement("h2");
    h.textContent = "📞 " + (data.title || "Family notified");
    const p = document.createElement("p");
    p.textContent = "Reason: " + (data.reason || "needs help") + ".";
    li.append(h, p);
    if (data.simulated) {
      const fine = document.createElement("p");
      fine.className = "fine";
      fine.textContent = "Demo: in this version the message is saved, not actually sent.";
      li.appendChild(fine);
    }
    log.appendChild(li);
  }

  function addError(retry) {
    const li = addBot({ text: "Sorry, I can't reach Helper right now. Please wait a moment and try again." });
    li.classList.add("error");
    li.appendChild(makeChoices([{ title: "🔁 Try again" }], () => {
      li.querySelector(".choice-btn").disabled = true;
      retry();
    }));
    scrollToEnd();
  }

  let lastInputWasChoice = true; // first screen: put focus on the first choice

  function renderResponses(messages) {
    // Keep earlier choices usable unless this reply brings new ones
    // (e.g. "Sorry, I need a yes or a no" re-uses the Yes/No above it).
    if (messages.some((m) => Array.isArray(m.buttons) && m.buttons.length)) disableOldChoices();

    const toSpeak = [];
    const slow = messages.some((m) => m.custom && m.custom.speech_rate === "slow");
    let lastWithButtons = null;
    let lastButtons = null;
    let endsWithQuestion = false;

    messages.forEach((m) => {
      if (m.custom && m.custom.type === "caregiver_alert") {
        addAlertCard(m.custom);
        toSpeak.push({ text: "I let your family know.", slow });
        return;
      }
      if (m.custom && !m.text && !m.image && !m.buttons) return; // e.g. speech_rate only
      const li = addBot(m);
      if (m.buttons && m.buttons.length) { lastWithButtons = li; lastButtons = m.buttons; }
      if (m.text) {
        toSpeak.push({ text: m.text, slow });
        endsWithQuestion = /\?\s*$/.test(m.text);
      }
    });
    if (lastButtons) toSpeak.push({ text: choicesSentence(lastButtons), slow });

    // Only move focus to the new choices if the user was using choices;
    // never pull focus away from someone who is typing.
    if (lastWithButtons && lastInputWasChoice) {
      const first = lastWithButtons.querySelector(".choice-btn");
      if (first) first.focus({ preventScroll: true });
    }
    scrollToEnd();

    const expectsAnswer = endsWithQuestion || !!lastButtons;
    const listenAfter = () => { if (handsFree && expectsAnswer) startListening(); };
    if (toSpeak.length) {
      lastSpoken = toSpeak;
      speak(toSpeak, { onDone: listenAfter });
    } else {
      listenAfter();
    }
  }

  // ---- talking to Rasa --------------------------------------------------------
  let busy = false;
  const queue = [];

  function setBusy(on) {
    busy = on;
    typing.hidden = !on;
    document.body.classList.toggle("is-busy", on);
    sendBtn.disabled = on;
    log.querySelectorAll(".choice-btn:not([data-retired])").forEach((b) => { b.disabled = on; });
  }

  async function post(message) {
    const res = await fetch(WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender, message }),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  }

  /** Send one message. shownAs === null sends it silently (no "You" bubble). */
  async function send(message, shownAs) {
    if (!message) return;
    if (busy) { queue.push([message, shownAs]); return; } // never drop a tap
    if (shownAs !== null) addUser(shownAs || message);
    setBusy(true);
    try {
      renderResponses(await post(message));
    } catch (err) {
      console.error(err);
      addError(() => send(message, null));
    } finally {
      setBusy(false);
      const next = queue.shift();
      if (next) send(next[0], next[1]);
    }
  }

  /** Home, first load and "new user" all start from the same clean point. */
  async function startOver() {
    if (synth) synth.cancel();
    if (listening && recognizer) recognizer.abort();
    log.innerHTML = "";
    lastInputWasChoice = true;
    setBusy(true);
    try {
      await post("/restart");        // clear any half-finished conversation
      renderResponses(await post("/session_start"));
    } catch (err) {
      console.error(err);
      addError(startOver);
    } finally {
      setBusy(false);
    }
  }

  $("home-btn").addEventListener("click", startOver);

  $("type-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    lastInputWasChoice = false;
    send(text);
  });

  $("pilltime-btn").addEventListener("click", () => {
    lastInputWasChoice = true;
    send("/check_in", "⏰ (It's pill time)");
  });
  $("newuser-btn").addEventListener("click", () => {
    sender = newSenderId();
    store.set("helper_sender", sender);
    startOver();
  });

  // ---- speech in (speech to text) ---------------------------------------------
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognizer = null;
  let listening = false;

  function setListening(on) {
    listening = on;
    micBtn.setAttribute("aria-pressed", String(on));
    micLabel.textContent = on ? "Listening… tap to stop" : "Tap to talk";
  }

  function startListening() {
    if (!recognizer || listening || busy) return;
    if (synth) synth.cancel(); // don't let Helper's voice talk over the user
    try { recognizer.start(); } catch (e) { /* already started */ }
  }

  if (!Recognition) {
    micBtn.disabled = true;
    $("handsfree-btn").disabled = true;
    micLabel.textContent = "Talking not available";
    $("voice-note").hidden = false;
  } else {
    recognizer = new Recognition();
    recognizer.lang = "en-US";
    recognizer.interimResults = true;
    recognizer.continuous = false;
    recognizer.maxAlternatives = 1;

    let finalText = "";
    recognizer.onstart = () => {
      finalText = "";
      setListening(true);
      heard.hidden = false;
      heard.textContent = "I'm listening…";
    };
    recognizer.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      // Show exactly what was heard, so nothing is silently "autocorrected".
      heard.textContent = "I heard: " + (finalText + interim).trim();
    };
    recognizer.onerror = (event) => {
      setListening(false);
      if (event.error === "aborted") { heard.hidden = true; return; }
      heard.hidden = false;
      heard.textContent = event.error === "not-allowed"
        ? "Please allow the microphone, or tap the buttons instead."
        : "I didn't hear anything. Tap the microphone and try again.";
    };
    recognizer.onend = () => {
      setListening(false);
      const text = finalText.trim();
      if (text) {
        heard.hidden = true;
        lastInputWasChoice = false;
        send(text);
      }
    };

    micBtn.addEventListener("click", () => {
      if (listening) { recognizer.stop(); return; }
      startListening();
    });
  }

  startOver();
})();
