// ============================================================
// Asisten AI Gemini untuk Web Produk Klimatologi BMKG
// Mendukung dua mode:
// 1. Lewat Cloudflare Worker (/ai) jika GEMINI_API_KEY sudah dipasang di Worker
// 2. Langsung ke Gemini API menggunakan API Key lokal (disimpan di localStorage browser)
// ============================================================
(function () {
  var STORAGE_KEY = "bmkg_gemini_api_key";
  var MODEL_KEY = "bmkg_gemini_model";
  var DEFAULT_MODEL = "gemini-flash-lite-latest";
  var MODELS = [
    { id: "gemini-flash-lite-latest", label: "Gemini Flash-Lite (Cepat & Stabil)" },
    { id: "gemini-flash-latest", label: "Gemini Flash (Terbaru)" },
    { id: "gemini-3-flash-preview", label: "Gemini 3 Flash Preview" },
    { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" }
  ];

  var WORKER_AI = typeof BMKG_WORKER === "string" && BMKG_WORKER
    ? BMKG_WORKER.replace(/\/+$/, "") + "/ai"
    : "";

  var history = [];
  var sedangKirim = false;
  var workerTersedia = null; // null = belum dicek, true/false setelah dicoba

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function getApiKey() {
    try { return (localStorage.getItem(STORAGE_KEY) || "").trim(); } catch (e) { return ""; }
  }
  function setApiKey(val) {
    try {
      var v = (val || "").trim();
      if (v) localStorage.setItem(STORAGE_KEY, v);
      else localStorage.removeItem(STORAGE_KEY);
    } catch (e) {}
  }
  function getModel() {
    try {
      var m = localStorage.getItem(MODEL_KEY);
      return MODELS.some(function (x) { return x.id === m; }) ? m : DEFAULT_MODEL;
    } catch (e) { return DEFAULT_MODEL; }
  }
  function setModel(m) {
    try { localStorage.setItem(MODEL_KEY, m); } catch (e) {}
  }

  // Kumpulkan konteks data yang sedang tampil di web agar Gemini bisa menjawab akurat
  function kumpulkanKonteks() {
    var bagian = [];
    var tabAktif = document.querySelector(".panel.active");
    var tabId = tabAktif ? tabAktif.id : "bmkg";
    bagian.push("Tab aktif saat ini: " + tabId);

    // 1. Info cuaca yang sedang dipilih
    var judulCuaca = document.getElementById("cuaca-judul");
    var suhuEl = document.getElementById("st-suhu");
    var huEl = document.getElementById("st-hu");
    var anginEl = document.getElementById("st-angin");
    var hujanEl = document.getElementById("st-hujan");
    if (judulCuaca && judulCuaca.textContent.trim()) {
      bagian.push(
        "Lokasi prakiraan cuaca terpilih: " + judulCuaca.textContent.trim() +
        " | Rata-rata suhu: " + (suhuEl ? suhuEl.textContent : "-") +
        ", kelembapan: " + (huEl ? huEl.textContent : "-") +
        ", angin: " + (anginEl ? anginEl.textContent : "-") +
        ", total curah hujan: " + (hujanEl ? hujanEl.textContent : "-")
      );
      if (typeof cuacaData !== "undefined" && cuacaData && cuacaData.hari && cuacaData.hari.length) {
        var ringkasHari = cuacaData.hari.slice(0, 3).map(function (h) {
          var contoh = (h.items || []).slice(0, 4).map(function (it) {
            return (it.waktu || "").slice(11, 16) + " " + it.cuaca + " (" + it.t + "C, hujan " + (it.tp || 0) + "mm)";
          }).join("; ");
          return h.tgl + ": " + contoh;
        }).join(" || ");
        bagian.push("Detail prakiraan cuaca per jam: " + ringkasHari);
      }
    }

    // 2. Peringatan dini cuaca
    var warnBox = document.getElementById("peringatan");
    if (warnBox && warnBox.textContent.trim() && !/Memuat data/i.test(warnBox.textContent)) {
      var teksWarn = warnBox.textContent.replace(/\s+/g, " ").trim().slice(0, 800);
      bagian.push("Peringatan dini BMKG: " + teksWarn);
    }

    // 3. Gempa terkini & terdekat
    var gempaBox = document.getElementById("gempa-terkini");
    if (gempaBox && gempaBox.textContent.trim() && !/Memuat data/i.test(gempaBox.textContent)) {
      var teksGempa = gempaBox.textContent.replace(/\s+/g, " ").trim().slice(0, 600);
      bagian.push("Gempa terkini M>=5 / dirasakan: " + teksGempa);
    }
    var gempaDekatBox = document.getElementById("gempa-dekat");
    if (gempaDekatBox && gempaDekatBox.textContent.trim()) {
      bagian.push("Status gempa sekitar lokasi user: " + gempaDekatBox.textContent.replace(/\s+/g, " ").trim().slice(0, 400));
    }

    // 4. Filter inaWMS / InaRCM yang sedang aktif
    var awmsJenis = document.getElementById("awms-jenis");
    var awmsVar = document.getElementById("awms-var");
    var awmsDate = document.getElementById("awms-date");
    var awmsKota = document.getElementById("awms-kota");
    if (tabId === "inawms" && awmsJenis) {
      bagian.push(
        "Pengaturan inaWMS: jenis=" + awmsJenis.value +
        (awmsVar ? ", variabel=" + awmsVar.value : "") +
        (awmsDate && awmsDate.value ? ", tanggal=" + awmsDate.value : "") +
        (awmsKota && awmsJenis.value === "kota" ? ", kota=" + awmsKota.value : "")
      );
    }
    var rcmForm = document.getElementById("f-rcm");
    if (tabId === "inarcm" && rcmForm) {
      var v = Object.fromEntries(new FormData(rcmForm).entries());
      bagian.push("Pengaturan InaRCM: variabel=" + v.var + ", jenis=" + v.tipe + ", bulan inisial=" + v.init);
    }

    return bagian.join("\n");
  }

  function buatSystemPrompt() {
    return [
      "Kamu adalah Asisten AI Gemini yang cerdas, ramah, dan serba bisa yang terpasang di website Produk Klimatologi BMKG.",
      "PENTING: Kamu TIDAK dibatasi hanya untuk topik cuaca/BMKG. Jika pengguna bertanya tentang topik umum apa pun (pengetahuan umum, sains, pelajaran, matematika, coding, sejarah, resep, penulisan, terjemahan, tips sehari-hari, dll.), jawab langsung dengan lengkap, akurat, dan membantu dalam bahasa Indonesia (atau bahasa yang dipakai pengguna).",
      "Jika pertanyaan pengguna berkaitan dengan data cuaca, radar hujan, gempa, inaWMS (OLR, PWAT, MJO, Kelvin, ER, MRG/TD, Low frequency), atau InaRCM pada halaman website ini, gunakan data live pada bagian KONTEKS HALAMAN SAAT INI di bawah bila tersedia (jangan mengarang angka live).",
      "Catatan ilmiah klimatologi: pada OLR, anomali negatif biasanya menunjukkan pertumbuhan awan konvektif yang lebih aktif (potensi hujan meningkat), sedangkan anomali positif lebih cerah/kering. Pada PWAT, anomali positif berarti kandungan uap air atmosfer lebih tinggi (lebih lembap/basah).",
      "Khusus untuk info darurat gempa/cuaca ekstrem, ingatkan pengguna tetap memantau kanal resmi BMKG (bmkg.go.id / InfoBMKG).",
      "",
      "--- KONTEKS HALAMAN SAAT INI ---",
      kumpulkanKonteks()
    ].join("\n");
  }

  // Render teks balasan AI dengan aman (mendukung paragraf, bullet, dan **tebal** tanpa XSS)
  function renderTeksAman(target, teks) {
    target.textContent = "";
    var barisList = String(teks || "").split(/\r?\n/);
    var ul = null;

    function tambahInline(parent, str) {
      var parts = str.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
      parts.forEach(function (part) {
        if (!part) return;
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          parent.appendChild(el("strong", null, part.slice(2, -2)));
        } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          parent.appendChild(el("code", null, part.slice(1, -1)));
        } else {
          parent.appendChild(document.createTextNode(part));
        }
      });
    }

    barisList.forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed) {
        ul = null;
        return;
      }
      var bullet = /^[-*•]\s+(.*)$/.exec(trimmed) || /^\d+\.\s+(.*)$/.exec(trimmed);
      if (bullet) {
        if (!ul) {
          ul = el("ul", "ai-list");
          target.appendChild(ul);
        }
        var li = el("li");
        tambahInline(li, bullet[1]);
        ul.appendChild(li);
      } else {
        ul = null;
        var p = el("p", "ai-p");
        tambahInline(p, trimmed);
        target.appendChild(p);
      }
    });
  }

  // Bangun UI Widget AI
  var fab = el("button", "ai-fab", "✨ Tanya AI");
  fab.type = "button";
  fab.setAttribute("aria-label", "Buka Asisten AI Gemini");
  fab.title = "Tanya Asisten AI Gemini";

  var panel = el("section", "ai-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Asisten AI Gemini");
  panel.hidden = true;

  panel.innerHTML =
    '<div class="ai-head">' +
      '<div class="ai-title"><b>✨ Asisten AI Gemini</b><span>Tanya apa saja • Umum, Cuaca &amp; Iklim BMKG</span></div>' +
      '<div class="ai-head-acts">' +
        '<button type="button" class="ai-icon-btn" id="ai-reset" title="Hapus riwayat chat" aria-label="Hapus riwayat chat">🗑️</button>' +
        '<button type="button" class="ai-icon-btn" id="ai-cfg-btn" title="Pengaturan API Key & Model" aria-label="Pengaturan API Key">⚙️</button>' +
        '<button type="button" class="ai-icon-btn" id="ai-close" title="Tutup" aria-label="Tutup">✕</button>' +
      '</div>' +
    '</div>' +
    '<div class="ai-cfg" id="ai-cfg" hidden>' +
      '<p class="ai-cfg-note">Masukkan <b>Gemini API Key</b> (gratis dari <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a>) untuk uji coba langsung di browser, atau pasang secret <code>GEMINI_API_KEY</code> di Cloudflare Worker.</p>' +
      '<label class="ai-cfg-lbl">API Key Gemini (tersimpan di browser ini)' +
        '<div class="ai-cfg-row">' +
          '<input type="password" id="ai-key-input" placeholder="AIzaSy..." autocomplete="off">' +
          '<button type="button" class="ai-btn-small" id="ai-key-save">Simpan</button>' +
        '</div>' +
      '</label>' +
      '<label class="ai-cfg-lbl">Model Gemini' +
        '<select id="ai-model-select"></select>' +
      '</label>' +
      '<p class="ai-cfg-status" id="ai-cfg-status"></p>' +
    '</div>' +
    '<div class="ai-msgs" id="ai-msgs" aria-live="polite"></div>' +
    '<div class="ai-prompts" id="ai-prompts"></div>' +
    '<form class="ai-form" id="ai-form">' +
      '<textarea id="ai-input" rows="1" placeholder="Tanya apa saja (umum, cuaca, gempa, atau inaWMS)..."></textarea>' +
      '<button type="submit" class="ai-send" id="ai-send">Kirim</button>' +
    '</form>';

  document.body.appendChild(fab);
  document.body.appendChild(panel);

  var msgsEl = document.getElementById("ai-msgs");
  var promptsEl = document.getElementById("ai-prompts");
  var inputEl = document.getElementById("ai-input");
  var sendBtn = document.getElementById("ai-send");
  var cfgBox = document.getElementById("ai-cfg");
  var keyInput = document.getElementById("ai-key-input");
  var modelSel = document.getElementById("ai-model-select");
  var cfgStatus = document.getElementById("ai-cfg-status");

  MODELS.forEach(function (m) {
    var o = el("option", null, m.label);
    o.value = m.id;
    modelSel.appendChild(o);
  });
  modelSel.value = getModel();
  keyInput.value = getApiKey();

  function updateCfgStatus() {
    var k = getApiKey();
    if (k) {
      cfgStatus.textContent = "✅ API Key lokal tersimpan (" + k.slice(0, 6) + "••••). Siap digunakan.";
    } else if (workerTersedia === true) {
      cfgStatus.textContent = "✅ Terhubung melalui Cloudflare Worker BMKG.";
    } else {
      cfgStatus.textContent = "ℹ️ Belum ada API Key lokal. Jika Cloudflare Worker belum di-update dengan GEMINI_API_KEY, isi API Key Anda di atas.";
    }
  }
  updateCfgStatus();

  var SARAN = [
    "Ringkas cuaca & peringatan dini saat ini",
    "Analisis gempa terkini di halaman ini",
    "Apa arti OLR negatif dan PWAT di inaWMS?",
    "Jelaskan fungsi MJO, Kelvin, dan Rossby (ER)"
  ];
  SARAN.forEach(function (teks) {
    var b = el("button", "ai-chip", teks);
    b.type = "button";
    b.addEventListener("click", function () {
      inputEl.value = teks;
      kirimPesan();
    });
    promptsEl.appendChild(b);
  });

  function tambahBubble(role, teks, isLoading) {
    var wrap = el("div", "ai-msg " + (role === "user" ? "ai-user" : "ai-bot") + (isLoading ? " ai-loading" : ""));
    var body = el("div", "ai-bubble");
    if (role === "user") {
      body.textContent = teks;
    } else if (isLoading) {
      body.textContent = teks;
    } else {
      renderTeksAman(body, teks);
    }
    wrap.appendChild(body);
    msgsEl.appendChild(wrap);
    msgsEl.scrollTop = msgsEl.scrollHeight;
    return wrap;
  }

  function sambutanAwal() {
    msgsEl.textContent = "";
    tambahBubble(
      "bot",
      "Halo! Saya **Asisten AI Gemini**.\n\nAnda bisa menanyakan **apa saja** di sini — pengetahuan umum, pelajaran, coding, penulisan, maupun analisis data **cuaca, radar hujan, gempa terkini, inaWMS, dan InaRCM** di web ini!"
    );
  }
  sambutanAwal();

  function panggilWorker(payload) {
    if (!WORKER_AI) return Promise.reject(new Error("NO_WORKER"));
    return fetch(WORKER_AI, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var msg = typeof d.error === "string"
            ? d.error
            : (d.error && d.error.message) || ("HTTP " + r.status);
          var err = new Error(msg);
          err.status = r.status;
          err.code = d.code || (d.error && d.error.status) || "";
          throw err;
        }
        workerTersedia = true;
        return d;
      });
    });
  }

  function panggilLangsung(apiKey, model, payload) {
    var url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: payload.systemInstruction,
        contents: payload.contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: 2048 }
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var msg = (d.error && d.error.message) || ("HTTP " + r.status);
          throw new Error(msg);
        }
        return d;
      });
    });
  }

  function ekstrakTeksGemini(data) {
    var cand = data && data.candidates && data.candidates[0];
    var parts = cand && cand.content && cand.content.parts;
    if (!parts || !parts.length) return "";
    return parts.map(function (p) { return p.text || ""; }).join("").trim();
  }

  function kirimPesan() {
    if (sedangKirim) return;
    var teks = inputEl.value.trim();
    if (!teks) return;

    inputEl.value = "";
    inputEl.style.height = "auto";
    tambahBubble("user", teks);

    history.push({ role: "user", parts: [{ text: teks }] });
    if (history.length > 14) history = history.slice(-14);

    var model = getModel();
    var payload = {
      model: model,
      systemInstruction: { parts: [{ text: buatSystemPrompt() }] },
      contents: history
    };

    var loadingEl = tambahBubble("bot", "Sedang menganalisis dengan Gemini...", true);
    sedangKirim = true;
    sendBtn.disabled = true;

    var apiKey = getApiKey();
    var req;
    if (apiKey) {
      req = panggilLangsung(apiKey, model, payload);
    } else if (WORKER_AI && workerTersedia !== false) {
      req = panggilWorker(payload).catch(function (err) {
        if (err.status === 404 || err.status === 405 || err.status === 501 || err.code === "NO_WORKER_KEY") {
          workerTersedia = false;
          updateCfgStatus();
        }
        throw err;
      });
    } else {
      req = Promise.reject(new Error("NEED_KEY"));
    }

    req.then(function (data) {
      var balasan = ekstrakTeksGemini(data);
      if (!balasan) throw new Error("Gemini tidak mengembalikan teks jawaban.");
      history.push({ role: "model", parts: [{ text: balasan }] });
      loadingEl.classList.remove("ai-loading");
      renderTeksAman(loadingEl.querySelector(".ai-bubble"), balasan);
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }).catch(function (err) {
      history.pop();
      loadingEl.classList.remove("ai-loading");
      var bubble = loadingEl.querySelector(".ai-bubble");
      if (err.message === "NEED_KEY" || err.status === 404 || err.status === 405 || err.status === 501 || err.code === "NO_WORKER_KEY") {
        cfgBox.hidden = false;
        renderTeksAman(
          bubble,
          "API Key Gemini belum terpasang.\n\nMasukkan **Gemini API Key** Anda di kotak **⚙️ Pengaturan** di atas (dapatkan gratis di **aistudio.google.com/apikey**) lalu klik **Simpan**, atau perbarui Cloudflare Worker (`alat/worker.js`) dengan secret `GEMINI_API_KEY`."
        );
        keyInput.focus();
      } else {
        renderTeksAman(bubble, "Maaf, permintaan ke Gemini gagal: `" + err.message + "`");
      }
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }).finally(function () {
      sedangKirim = false;
      sendBtn.disabled = false;
    });
  }

  // Event listeners
  fab.addEventListener("click", function () {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      inputEl.focus();
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }
  });
  document.getElementById("ai-close").addEventListener("click", function () {
    panel.hidden = true;
  });
  document.getElementById("ai-cfg-btn").addEventListener("click", function () {
    cfgBox.hidden = !cfgBox.hidden;
    updateCfgStatus();
  });
  document.getElementById("ai-reset").addEventListener("click", function () {
    history = [];
    sambutanAwal();
  });
  document.getElementById("ai-key-save").addEventListener("click", function () {
    setApiKey(keyInput.value);
    updateCfgStatus();
    if (getApiKey()) cfgBox.hidden = true;
  });
  modelSel.addEventListener("change", function () {
    setModel(modelSel.value);
  });
  document.getElementById("ai-form").addEventListener("submit", function (e) {
    e.preventDefault();
    kirimPesan();
  });
  inputEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      kirimPesan();
    }
  });
  inputEl.addEventListener("input", function () {
    this.style.height = "auto";
    this.style.height = Math.min(this.scrollHeight, 100) + "px";
  });
})();
