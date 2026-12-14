// ============================================================
// Peta Radar Hujan (RainViewer) & Awan/Angin Live (Windy)
// Untuk sub-tab Meteorologi pada Info BMKG
// ============================================================
(function () {
  var RV_API = "https://api.rainviewer.com/public/weather-maps.json";
  var elMap = document.getElementById("radar-map");
  if (!elMap) return;

  var btnModeRv = document.getElementById("radar-mode-rv");
  var btnModeWindy = document.getElementById("radar-mode-windy");
  var rvPanel = document.getElementById("radar-rv-panel");
  var windyPanel = document.getElementById("radar-windy-panel");
  var windyFrame = document.getElementById("windy-frame");
  var btnWindyLok = document.getElementById("windy-fit-lok");

  var btnPrev = document.getElementById("radar-prev");
  var btnPlay = document.getElementById("radar-play");
  var btnNext = document.getElementById("radar-next");
  var btnFitId = document.getElementById("radar-fit-id");
  var btnFitLok = document.getElementById("radar-fit-lok");
  var btnRefresh = document.getElementById("radar-refresh");
  var sliderEl = document.getElementById("radar-slider");
  var opEl = document.getElementById("radar-op");
  var covEl = document.getElementById("radar-cov");
  var waktuEl = document.getElementById("radar-waktu");

  var map = null;
  var markerLayer = null;
  var covLayer = null;
  var activeTileLayer = null;
  var tileCache = {};
  var frames = [];
  var host = "https://tilecache.rainviewer.com";
  var idx = 0;
  var timer = null;
  var lastFetchAt = 0;
  var lokasiAktif = null; // { lat, lon, nama }
  var windyLayer = "clouds";
  var windyLoaded = false;

  function fmtWaktu(unixSec) {
    var d = new Date(unixSec * 1000);
    return d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) +
      " (" + d.toLocaleDateString("id-ID", { day: "numeric", month: "short" }) + ")";
  }

  function pastikanMap() {
    if (typeof L === "undefined" || elMap.offsetParent === null) return null;
    if (!map) {
      map = L.map(elMap, { center: [-2.2, 118], zoom: 5, minZoom: 3, maxZoom: 14 });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 18
      }).addTo(map);
      covLayer = L.tileLayer(host + "/v2/coverage/0/512/{z}/{x}/{y}/0/0_0.png", {
        tileSize: 512,
        zoomOffset: -1,
        maxNativeZoom: 7,
        maxZoom: 14,
        opacity: 0.14,
        zIndex: 5
      });
      if (!covEl || covEl.checked) covLayer.addTo(map);
      markerLayer = L.layerGroup().addTo(map);
      gambarMarkerLokasi();
    }
    return map;
  }

  function gambarMarkerLokasi() {
    if (!markerLayer) return;
    markerLayer.clearLayers();
    if (!lokasiAktif) return;
    L.circleMarker([lokasiAktif.lat, lokasiAktif.lon], {
      radius: 7,
      color: "#ffffff",
      weight: 3,
      fillColor: "#0a63b8",
      fillOpacity: 1
    }).bindPopup("<b>" + String(lokasiAktif.nama || "Lokasi Dipilih").replace(/</g, "&lt;") + "</b>")
      .addTo(markerLayer);
  }

  function fokusLokasi(zoomLevel) {
    var m = pastikanMap();
    if (!m || !lokasiAktif) return;
    m.setView([lokasiAktif.lat, lokasiAktif.lon], zoomLevel || 7);
  }

  function tampilkanFrame(i) {
    if (!frames.length) return;
    idx = (i + frames.length) % frames.length;
    sliderEl.value = String(idx);
    var f = frames[idx];
    waktuEl.textContent = fmtWaktu(f.time) + (idx === frames.length - 1 ? " · Terbaru" : "");

    var m = pastikanMap();
    if (!m) return;

    var op = (parseInt(opEl.value, 10) || 75) / 100;
    var url = host + f.path + "/512/{z}/{x}/{y}/2/1_1.png";
    if (!tileCache[f.path]) {
      tileCache[f.path] = L.tileLayer(url, {
        tileSize: 512,
        zoomOffset: -1,
        maxNativeZoom: 7,
        maxZoom: 14,
        opacity: op,
        zIndex: 10,
        attribution: 'Radar &copy; <a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a>'
      });
    }
    var nextLayer = tileCache[f.path];
    nextLayer.setOpacity(op);
    if (activeTileLayer && activeTileLayer !== nextLayer) {
      m.removeLayer(activeTileLayer);
    }
    if (!m.hasLayer(nextLayer)) {
      nextLayer.addTo(m);
    }
    activeTileLayer = nextLayer;
  }

  function stopAnimasi() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    btnPlay.textContent = "▶ Putar";
    btnPlay.setAttribute("aria-pressed", "false");
  }

  function putarAnimasi() {
    if (timer || !frames.length) {
      stopAnimasi();
      return;
    }
    btnPlay.textContent = "⏸ Jeda";
    btnPlay.setAttribute("aria-pressed", "true");
    function tick() {
      if (elMap.offsetParent === null || rvPanel.hidden) {
        stopAnimasi();
        return;
      }
      tampilkanFrame(idx + 1);
      var jeda = idx === frames.length - 1 ? 1500 : 850;
      timer = setTimeout(tick, jeda);
    }
    timer = setTimeout(tick, 750);
  }

  function muatDataRadar(paksa) {
    var sekarang = Date.now();
    if (!paksa && frames.length && sekarang - lastFetchAt < 120000) {
      tampilkanFrame(idx);
      return;
    }
    waktuEl.textContent = "Memuat data radar...";
    fetch(RV_API)
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (d) {
        var past = (d && d.radar && d.radar.past) || [];
        if (!past.length) throw new Error("Data radar kosong");
        lastFetchAt = Date.now();
        host = d.host || "https://tilecache.rainviewer.com";
        // Ambil maksimal 8 frame terakhir (~70–80 menit) agar ringan & ramah limit API
        frames = past.slice(-8);
        tileCache = {};
        if (activeTileLayer && map) {
          map.removeLayer(activeTileLayer);
          activeTileLayer = null;
        }
        sliderEl.max = String(frames.length - 1);
        tampilkanFrame(frames.length - 1);
      })
      .catch(function () {
        waktuEl.textContent = "Radar belum dapat dimuat (periksa koneksi).";
      });
  }

  function muatWindy(useLokasi) {
    var lat = useLokasi && lokasiAktif ? lokasiAktif.lat : -2.2;
    var lon = useLokasi && lokasiAktif ? lokasiAktif.lon : 118;
    var zoom = useLokasi && lokasiAktif ? 7 : 5;
    windyFrame.src =
      "https://embed.windy.com/embed.html?type=map&location=coordinates&metricRain=mm&metricTemp=%C2%B0C&metricWind=km/h" +
      "&zoom=" + zoom + "&overlay=" + encodeURIComponent(windyLayer) +
      "&product=ecmwf&level=surface&lat=" + lat.toFixed(4) + "&lon=" + lon.toFixed(4) +
      "&detailLat=" + lat.toFixed(4) + "&detailLon=" + lon.toFixed(4) +
      (useLokasi && lokasiAktif ? "&marker=true" : "");
    windyLoaded = true;
  }

  function gantiMode(mode) {
    var keWindy = mode === "windy";
    btnModeRv.classList.toggle("on", !keWindy);
    btnModeRv.setAttribute("aria-selected", !keWindy ? "true" : "false");
    btnModeWindy.classList.toggle("on", keWindy);
    btnModeWindy.setAttribute("aria-selected", keWindy ? "true" : "false");
    rvPanel.hidden = keWindy;
    windyPanel.hidden = !keWindy;
    if (keWindy) {
      stopAnimasi();
      if (!windyLoaded) muatWindy(!!lokasiAktif);
    } else {
      window.segarkanRadarCuaca();
    }
  }

  btnModeRv.addEventListener("click", function () { gantiMode("rv"); });
  btnModeWindy.addEventListener("click", function () { gantiMode("windy"); });

  windyPanel.querySelectorAll("[data-windy-layer]").forEach(function (b) {
    b.addEventListener("click", function () {
      windyLayer = b.dataset.windyLayer;
      windyPanel.querySelectorAll("[data-windy-layer]").forEach(function (x) {
        x.classList.toggle("on", x === b);
      });
      muatWindy(!!lokasiAktif);
    });
  });
  if (btnWindyLok) {
    btnWindyLok.addEventListener("click", function () { muatWindy(true); });
  }

  btnPrev.addEventListener("click", function () { stopAnimasi(); tampilkanFrame(idx - 1); });
  btnNext.addEventListener("click", function () { stopAnimasi(); tampilkanFrame(idx + 1); });
  btnPlay.addEventListener("click", function () {
    if (timer) stopAnimasi();
    else putarAnimasi();
  });
  sliderEl.addEventListener("input", function () {
    stopAnimasi();
    tampilkanFrame(parseInt(this.value, 10) || 0);
  });
  opEl.addEventListener("input", function () {
    if (activeTileLayer) activeTileLayer.setOpacity((parseInt(this.value, 10) || 75) / 100);
  });
  if (covEl) {
    covEl.addEventListener("change", function () {
      var m = pastikanMap();
      if (!m || !covLayer) return;
      if (this.checked) covLayer.addTo(m);
      else m.removeLayer(covLayer);
    });
  }
  btnFitId.addEventListener("click", function () {
    var m = pastikanMap();
    if (m) m.setView([-2.2, 118], 5);
  });
  btnFitLok.addEventListener("click", function () { fokusLokasi(7); });
  btnRefresh.addEventListener("click", function () { stopAnimasi(); muatDataRadar(true); });

  window.setLokasiRadar = function (lok) {
    if (!lok || typeof lok.lat !== "number" || typeof lok.lon !== "number") return;
    var nama = [lok.desa, lok.kecamatan, lok.kotkab].filter(Boolean).join(", ");
    lokasiAktif = { lat: lok.lat, lon: lok.lon, nama: nama || "Lokasi Dipilih" };
    btnFitLok.hidden = false;
    if (btnWindyLok) btnWindyLok.hidden = false;
    gambarMarkerLokasi();
    fokusLokasi(7);
    if (!windyPanel.hidden || windyLoaded) muatWindy(true);
  };

  window.segarkanRadarCuaca = function () {
    if (elMap.offsetParent === null || rvPanel.hidden) {
      stopAnimasi();
      return;
    }
    setTimeout(function () {
      var m = pastikanMap();
      if (!m) return;
      m.invalidateSize();
      muatDataRadar(false);
    }, 60);
  };

  // Inisialisasi jika tab Meteorologi sedang terlihat saat awal buka
  if (typeof cuacaData !== "undefined" && cuacaData && cuacaData.lokasi) {
    window.setLokasiRadar(cuacaData.lokasi);
  }
  if (elMap.offsetParent !== null) {
    pastikanMap();
    muatDataRadar(false);
  }
})();
