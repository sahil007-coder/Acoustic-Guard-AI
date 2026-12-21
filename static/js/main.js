/**
 * AcousticGuard - Client Audio Streaming, Alert Tone Synthesizer, and UI Controller
 */

document.addEventListener("DOMContentLoaded", () => {
  // DOM Elements
  const strobeOverlay = document.getElementById("strobeOverlay");
  const strobeText = document.getElementById("strobeText");
  const strobeSubtext = document.getElementById("strobeSubtext");
  const dismissStrobeBtn = document.getElementById("dismissStrobeBtn");

  const connectionStatus = document.getElementById("connectionStatus");
  const connectionStatusText = document.getElementById("connectionStatusText");

  const mainAlertBanner = document.getElementById("mainAlertBanner");
  const bannerIcon = document.getElementById("bannerIcon");
  const bannerTitle = document.getElementById("bannerTitle");
  const bannerSubtitle = document.getElementById("bannerSubtitle");
  const bannerConfidence = document.getElementById("bannerConfidence");
  const bannerEngineStatus = document.getElementById("bannerEngineStatus");

  const micToggleBtn = document.getElementById("micToggleBtn");
  const micBtnText = document.getElementById("micBtnText");
  const micRecordingBadge = document.getElementById("micRecordingBadge");
  const micSecurityWarning = document.getElementById("micSecurityWarning");
  const waveformCanvas = document.getElementById("waveformCanvas");
  const canvasCtx = waveformCanvas.getContext("2d");

  const dropZone = document.getElementById("dropZone");
  const fileInput = document.getElementById("fileInput");
  const selectedFileInfo = document.getElementById("selectedFileInfo");
  const selectedFileName = document.getElementById("selectedFileName");
  const analyzeFileBtn = document.getElementById("analyzeFileBtn");

  const sampleButtons = document.querySelectorAll(".sample-btn");
  const sampleAudioPlayer = document.getElementById("sampleAudioPlayer");

  const toggleStrobe = document.getElementById("toggleStrobe");
  const toggleSound = document.getElementById("toggleSound");
  const toggleVibration = document.getElementById("toggleVibration");
  const thresholdSlider = document.getElementById("thresholdSlider");
  const thresholdVal = document.getElementById("thresholdVal");

  const telemStatus = document.getElementById("telemStatus");
  const telemTemporal = document.getElementById("telemTemporal");
  const telemReason = document.getElementById("telemReason");
  const historyTableBody = document.getElementById("historyTableBody");
  const clearHistoryBtn = document.getElementById("clearHistoryBtn");

  // Clean SVG Icons for Status Banner
  const BANNER_SVGS = {
    idle: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>`,
    hazard: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    awareness: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
    normal: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
  };

  // State Variables
  let isListening = false;
  let audioContext = null;
  let alertAudioContext = null;
  let mediaStream = null;
  let analyserNode = null;
  let scriptProcessor = null;
  let pcmBuffer = [];
  let isInferring = false;
  let muteCaptureUntil = 0;
  let animationFrameId = null;
  let currentFile = null;
  let strobeTimeout = null;

  // Secure Context Notice (only visible on plain non-localhost IP HTTP)
  const isSecureOrigin =
    window.isSecureContext ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";

  if (!isSecureOrigin && micSecurityWarning) {
    micSecurityWarning.classList.remove("hidden");
  }

  // Fast 16-bit PCM WAV Encoder
  function encodeWAV(samples, sampleRate = 16000) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);

    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, "data");
    view.setUint32(40, samples.length * 2, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }

    return new Blob([buffer], { type: "audio/wav" });
  }

  // Synthesize crisp emergency warning tone in real-time via Web Audio API
  function playHazardAlertSound(isEmergency = true) {
    if (!toggleSound || !toggleSound.checked) return;

    try {
      if (!alertAudioContext || alertAudioContext.state === "closed") {
        alertAudioContext = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (alertAudioContext.state === "suspended") {
        alertAudioContext.resume();
      }

      // Suppress live mic ingestion briefly so speaker chime isn't re-captured as input
      if (isListening) {
        muteCaptureUntil = performance.now() + (isEmergency ? 1500 : 800);
        pcmBuffer = [];
      }

      const now = alertAudioContext.currentTime;
      const pulses = isEmergency
        ? [
            { start: 0.0, dur: 0.16, freq: 880 },
            { start: 0.22, dur: 0.16, freq: 1175 },
            { start: 0.44, dur: 0.16, freq: 880 },
            { start: 0.66, dur: 0.26, freq: 1175 }
          ]
        : [
            { start: 0.0, dur: 0.12, freq: 660 },
            { start: 0.16, dur: 0.16, freq: 880 }
          ];

      for (const p of pulses) {
        const osc = alertAudioContext.createOscillator();
        const gain = alertAudioContext.createGain();
        osc.type = isEmergency ? "triangle" : "sine";
        osc.frequency.setValueAtTime(p.freq, now + p.start);

        gain.gain.setValueAtTime(0.001, now + p.start);
        gain.gain.exponentialRampToValueAtTime(isEmergency ? 0.28 : 0.16, now + p.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + p.start + p.dur);

        osc.connect(gain);
        gain.connect(alertAudioContext.destination);
        osc.start(now + p.start);
        osc.stop(now + p.start + p.dur + 0.02);
      }
    } catch (err) {
      console.warn("Alert sound playback skipped:", err);
    }
  }

  // ==========================================
  // 1. Tab Navigation
  // ==========================================
  const tabButtons = document.querySelectorAll(".tab-btn");
  const tabPanes = document.querySelectorAll(".tab-pane");

  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabButtons.forEach((b) => b.classList.remove("active"));
      tabPanes.forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const targetTab = document.getElementById(btn.dataset.tab);
      if (targetTab) targetTab.classList.add("active");
    });
  });

  // ==========================================
  // 2. Settings Handlers
  // ==========================================
  thresholdSlider.addEventListener("input", (e) => {
    thresholdVal.textContent = `${e.target.value}%`;
  });

  if (dismissStrobeBtn) {
    dismissStrobeBtn.addEventListener("click", () => {
      strobeOverlay.classList.remove("active");
      if (strobeTimeout) clearTimeout(strobeTimeout);
    });
  }

  // ==========================================
  // 3. Audio Visualizer
  // ==========================================
  function startVisualizer() {
    if (!audioContext || !analyserNode) return;
    const bufferLength = analyserNode.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    function draw() {
      animationFrameId = requestAnimationFrame(draw);
      analyserNode.getByteTimeDomainData(dataArray);

      canvasCtx.fillStyle = "#12151c";
      canvasCtx.fillRect(0, 0, waveformCanvas.width, waveformCanvas.height);

      canvasCtx.lineWidth = 2;
      canvasCtx.strokeStyle = isListening ? "#60a5fa" : "#353c4c";
      canvasCtx.beginPath();

      const sliceWidth = waveformCanvas.width / bufferLength;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        const v = dataArray[i] / 128.0;
        const y = (v * waveformCanvas.height) / 2;
        if (i === 0) canvasCtx.moveTo(x, y);
        else canvasCtx.lineTo(x, y);
        x += sliceWidth;
      }

      canvasCtx.lineTo(waveformCanvas.width, waveformCanvas.height / 2);
      canvasCtx.stroke();
    }
    draw();
  }

  function stopVisualizer() {
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    canvasCtx.fillStyle = "#12151c";
    canvasCtx.fillRect(0, 0, waveformCanvas.width, waveformCanvas.height);
    canvasCtx.strokeStyle = "#272c38";
    canvasCtx.lineWidth = 1.5;
    canvasCtx.beginPath();
    canvasCtx.moveTo(0, waveformCanvas.height / 2);
    canvasCtx.lineTo(waveformCanvas.width, waveformCanvas.height / 2);
    canvasCtx.stroke();
  }
  stopVisualizer();

  // ==========================================
  // 4. Live Microphone Real-Time Stream
  // ==========================================
  async function toggleMicrophone() {
    if (!isListening) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (micSecurityWarning) micSecurityWarning.classList.remove("hidden");
        alert(
          "Microphone access is blocked on insecure HTTP IP addresses (" +
            window.location.hostname +
            "). Open http://localhost:5000 on this PC or open the HTTPS deployment link."
        );
        return;
      }

      try {
        // Warm up Web Audio alert context directly from click gesture
        if (!alertAudioContext || alertAudioContext.state === "closed") {
          alertAudioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (alertAudioContext.state === "suspended") {
          await alertAudioContext.resume();
        }

        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: true
          },
          video: false
        });

        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        if (audioContext.state === "suspended") {
          await audioContext.resume();
        }

        const actualSr = audioContext.sampleRate || 16000;
        const targetSamples = Math.floor(actualSr * 3.0);
        const slideSamples = Math.floor(targetSamples / 2);

        const source = audioContext.createMediaStreamSource(mediaStream);
        analyserNode = audioContext.createAnalyser();
        analyserNode.fftSize = 2048;
        source.connect(analyserNode);

        pcmBuffer = [];
        const bufferSize = 4096;
        scriptProcessor = audioContext.createScriptProcessor(bufferSize, 1, 1);
        const silentGain = audioContext.createGain();
        silentGain.gain.value = 0;
        source.connect(scriptProcessor);
        scriptProcessor.connect(silentGain);
        silentGain.connect(audioContext.destination);

        scriptProcessor.onaudioprocess = async (e) => {
          if (!isListening) return;
          if (performance.now() < muteCaptureUntil) return;

          const inputData = e.inputBuffer.getChannelData(0);
          for (let i = 0; i < inputData.length; i++) {
            pcmBuffer.push(inputData[i]);
          }

          if (pcmBuffer.length >= targetSamples && !isInferring) {
            const chunk = pcmBuffer.slice(0, targetSamples);
            pcmBuffer = pcmBuffer.slice(slideSamples);

            isInferring = true;
            try {
              const wavBlob = encodeWAV(chunk, actualSr);
              await sendAudioForPrediction(wavBlob);
            } catch (err) {
              console.error("Live streaming inference error:", err);
            } finally {
              isInferring = false;
            }
          }
        };

        isListening = true;
        micToggleBtn.classList.add("btn-recording");
        micBtnText.textContent = "Stop Listening";
        micRecordingBadge.classList.remove("hidden");
        connectionStatus.classList.add("is-live");
        connectionStatusText.textContent = "Listening";
        if (micSecurityWarning) micSecurityWarning.classList.add("hidden");
        startVisualizer();

        bannerTitle.textContent = "Listening for Environmental Sounds";
        bannerSubtitle.textContent = "Processing live 3-second microphone windows.";
      } catch (err) {
        console.error("Microphone Access Error:", err);
        alert("Microphone Access Error: " + err.message);
      }
    } else {
      isListening = false;
      if (scriptProcessor) {
        scriptProcessor.disconnect();
        scriptProcessor.onaudioprocess = null;
        scriptProcessor = null;
      }
      if (mediaStream) {
        mediaStream.getTracks().forEach((track) => track.stop());
        mediaStream = null;
      }
      if (audioContext && audioContext.state !== "closed") {
        audioContext.close();
        audioContext = null;
      }

      pcmBuffer = [];
      micToggleBtn.classList.remove("btn-recording");
      micBtnText.textContent = "Start Listening";
      micRecordingBadge.classList.add("hidden");
      connectionStatus.classList.remove("is-live");
      connectionStatusText.textContent = "Ready";
      stopVisualizer();

      bannerIcon.innerHTML = BANNER_SVGS.idle;
      bannerTitle.textContent = "Monitoring Standby";
      bannerSubtitle.textContent = "Start listening or run a sample clip to monitor.";
    }
  }

  micToggleBtn.addEventListener("click", toggleMicrophone);

  // ==========================================
  // 5. File Upload Handling
  // ==========================================
  dropZone.addEventListener("click", () => fileInput.click());

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });

  dropZone.addEventListener("dragleave", () => {
    dropZone.classList.remove("dragover");
  });

  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files.length > 0) {
      handleSelectedFile(e.dataTransfer.files[0]);
    }
  });

  fileInput.addEventListener("change", (e) => {
    if (e.target.files.length > 0) {
      handleSelectedFile(e.target.files[0]);
    }
  });

  function handleSelectedFile(file) {
    currentFile = file;
    selectedFileName.textContent = file.name;
    selectedFileInfo.classList.remove("hidden");
  }

  analyzeFileBtn.addEventListener("click", async () => {
    if (!currentFile) return;
    analyzeFileBtn.textContent = "Analyzing...";
    analyzeFileBtn.disabled = true;
    await sendAudioForPrediction(currentFile);
    analyzeFileBtn.textContent = "Analyze";
    analyzeFileBtn.disabled = false;
  });

  // ==========================================
  // 6. Reference Sample Clips
  // ==========================================
  sampleButtons.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sampleFile = btn.dataset.sample;
      if (!sampleFile) return;

      sampleAudioPlayer.src = `/api/sample/${sampleFile}`;
      sampleAudioPlayer.classList.remove("hidden");
      sampleAudioPlayer.play().catch(() => {});

      try {
        bannerEngineStatus.textContent = "EVALUATING";
        const response = await fetch("/api/predict", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sample_name: sampleFile,
            threshold: Number(thresholdSlider.value) / 100
          })
        });
        const result = await response.json();
        updateUIWithPrediction(result);
      } catch (err) {
        console.error("Sample prediction error:", err);
      }
    });
  });

  // ==========================================
  // 7. Prediction REST Dispatcher
  // ==========================================
  async function sendAudioForPrediction(audioBlobOrFile) {
    const formData = new FormData();
    const fileName = audioBlobOrFile.name || "live_stream.wav";
    formData.append("audio", audioBlobOrFile, fileName);
    formData.append("threshold", String(Number(thresholdSlider.value) / 100));

    try {
      bannerEngineStatus.textContent = "EVALUATING";
      const response = await fetch("/api/predict", {
        method: "POST",
        body: formData
      });
      const result = await response.json();
      updateUIWithPrediction(result);
    } catch (err) {
      console.error("Inference Error:", err);
      bannerSubtitle.textContent = "Unable to classify audio. Check server status.";
    }
  }

  // ==========================================
  // 8. UI Update & Stabilization Display
  // ==========================================
  function updateUIWithPrediction(result) {
    if (!result.success) {
      console.warn("Prediction returned error:", result.error);
      return;
    }

    const {
      predicted_class,
      confidence,
      is_hazard,
      is_awareness,
      status,
      alert_triggered,
      reason,
      all_probabilities
    } = result;

    const confPct = (confidence * 100).toFixed(1);

    bannerTitle.textContent = predicted_class;
    bannerSubtitle.textContent = reason;
    bannerConfidence.textContent = `${confPct}%`;
    bannerEngineStatus.textContent = status;

    mainAlertBanner.classList.remove(
      "alert-idle",
      "alert-danger-active",
      "alert-awareness-active",
      "alert-normal-active"
    );

    const isAwarenessClass =
      is_awareness ||
      ["Dog Barking", "Door Knock / Bell", "Crying Baby"].includes(predicted_class);

    if (alert_triggered && is_hazard) {
      mainAlertBanner.classList.add("alert-danger-active");
      bannerIcon.innerHTML = BANNER_SVGS.hazard;
      triggerMultiModalAlert(predicted_class, confPct);
    } else if (isAwarenessClass && confidence >= 0.5) {
      mainAlertBanner.classList.add("alert-awareness-active");
      bannerIcon.innerHTML = BANNER_SVGS.awareness;
      if (toggleVibration && toggleVibration.checked && "vibrate" in navigator) {
        navigator.vibrate(200);
      }
    } else if (is_hazard) {
      mainAlertBanner.classList.add("alert-danger-active");
      bannerIcon.innerHTML = BANNER_SVGS.hazard;
    } else {
      mainAlertBanner.classList.add("alert-normal-active");
      bannerIcon.innerHTML = BANNER_SVGS.normal;
    }

    // Match probability bars strictly by class name (immune to JSON key ordering)
    if (all_probabilities) {
      for (const [cls, prob] of Object.entries(all_probabilities)) {
        const row = document.querySelector(`.prob-item[data-class="${CSS.escape(cls)}"]`);
        if (!row) continue;

        const valElem = row.querySelector(".prob-value");
        const barElem = row.querySelector(".prob-bar-fill");
        const pct = (prob * 100).toFixed(1);

        if (valElem) valElem.textContent = `${pct}%`;
        if (barElem) {
          barElem.style.width = `${pct}%`;
          barElem.classList.remove("hazard-fill", "awareness-fill");

          const isHazardCls = [
            "Siren (Emergency Vehicle)",
            "Car Horn (Traffic)",
            "Fire / Smoke Alarm",
            "Glass Breaking"
          ].includes(cls);
          const isAwareCls = [
            "Dog Barking",
            "Door Knock / Bell",
            "Crying Baby"
          ].includes(cls);

          if (isHazardCls && prob >= 0.4) {
            barElem.classList.add("hazard-fill");
          } else if (isAwareCls && prob >= 0.4) {
            barElem.classList.add("awareness-fill");
          }
        }
      }
    }

    telemStatus.textContent = status;
    telemTemporal.textContent = alert_triggered
      ? "Confirmed"
      : status === "COOLDOWN_SUPPRESSED"
      ? "Cooldown Active"
      : "Monitoring";
    telemReason.textContent = reason;

    fetchHistory();
  }

  // ==========================================
  // 9. Multi-Modal Alert (Strobe, Sound Tone, Haptics)
  // ==========================================
  function triggerMultiModalAlert(hazardName, confPct) {
    // 1. Audible Hazard Warning Tone (works seamlessly in Real-Time Mic & Uploads)
    playHazardAlertSound(true);

    // 2. High-Contrast Visual Strobe
    if (toggleStrobe && toggleStrobe.checked) {
      strobeText.textContent = hazardName.toUpperCase();
      strobeSubtext.textContent = `Confidence ${confPct}% — Verify your surroundings`;
      strobeOverlay.classList.add("active");

      if (strobeTimeout) clearTimeout(strobeTimeout);
      strobeTimeout = setTimeout(() => {
        strobeOverlay.classList.remove("active");
      }, 1800);
    }

    // 3. Haptic Vibration Pattern
    if (toggleVibration && toggleVibration.checked && "vibrate" in navigator) {
      navigator.vibrate([300, 100, 300, 100, 500]);
    }
  }

  // ==========================================
  // 10. Incident Log Fetching
  // ==========================================
  async function fetchHistory() {
    try {
      const res = await fetch("/api/history");
      const data = await res.json();
      if (!data.history || data.history.length === 0) {
        historyTableBody.innerHTML = `
          <tr class="empty-row">
            <td colspan="5">No incidents recorded yet.</td>
          </tr>
        `;
        return;
      }

      historyTableBody.innerHTML = data.history
        .map((item) => {
          const isNotice = item.status === "NOTIFIED";
          const badgeClass = isNotice ? "badge-awareness" : "badge-hazard";
          return `
            <tr>
              <td>#${item.id}</td>
              <td>${item.timestamp}</td>
              <td><span class="${badgeClass}">${item.hazard}</span></td>
              <td><strong>${item.confidence}</strong></td>
              <td><span class="badge-status">${item.status}</span></td>
            </tr>
          `;
        })
        .join("");
    } catch (e) {
      console.warn("Failed to fetch history:", e);
    }
  }

  clearHistoryBtn.addEventListener("click", async () => {
    await fetch("/api/clear_history", { method: "POST" });
    fetchHistory();
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  fetchHistory();
});
