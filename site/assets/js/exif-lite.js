/* 离线照片信息读取与压缩：仅在本地解析 JPEG 拍摄日期与坐标，零外部请求。 */
(function () {
  "use strict";

  var CITIES = [
    ["北京", 39.90, 116.41], ["上海", 31.23, 121.47], ["广州", 23.13, 113.26], ["深圳", 22.54, 114.06],
    ["杭州", 30.27, 120.15], ["南京", 32.06, 118.80], ["苏州", 31.30, 120.58], ["成都", 30.57, 104.07],
    ["重庆", 29.56, 106.55], ["武汉", 30.59, 114.31], ["西安", 34.34, 108.94], ["长沙", 28.23, 112.94],
    ["厦门", 24.48, 118.09], ["青岛", 36.07, 120.38], ["大连", 38.91, 121.61], ["天津", 39.08, 117.20],
    ["宁波", 29.87, 121.55], ["无锡", 31.49, 120.31], ["常州", 31.81, 119.97], ["扬州", 32.39, 119.41],
    ["合肥", 31.82, 117.23], ["福州", 26.07, 119.30], ["泉州", 24.87, 118.68], ["济南", 36.65, 117.12],
    ["烟台", 37.46, 121.45], ["威海", 37.51, 122.12], ["郑州", 34.75, 113.62], ["洛阳", 34.62, 112.45],
    ["昆明", 24.88, 102.83], ["大理", 25.60, 100.27], ["丽江", 26.86, 100.23], ["三亚", 18.25, 109.51],
    ["海口", 20.04, 110.20], ["桂林", 25.27, 110.29], ["南宁", 22.82, 108.37], ["贵阳", 26.65, 106.63],
    ["珠海", 22.27, 113.58], ["佛山", 23.02, 113.12], ["东莞", 23.02, 113.75], ["沈阳", 41.80, 123.43],
    ["哈尔滨", 45.80, 126.53], ["南昌", 28.68, 115.86], ["太原", 37.87, 112.55], ["兰州", 36.06, 103.83],
    ["香港", 22.32, 114.17], ["澳门", 22.20, 113.54], ["台北", 25.03, 121.56]
  ];

  function pad2(n) { return String(n).padStart(2, "0"); }

  function matchCity(lat, lng) {
    if (typeof lat !== "number" || typeof lng !== "number" || isNaN(lat) || isNaN(lng)) return "";
    var best = "", bestDist = 55;
    for (var i = 0; i < CITIES.length; i++) {
      var c = CITIES[i];
      var dLat = (lat - c[1]) * 111;
      var dLng = (lng - c[2]) * 111 * Math.cos(lat * Math.PI / 180);
      var km = Math.hypot(dLat, dLng);
      if (km < bestDist) { bestDist = km; best = c[0]; }
    }
    return best;
  }

  function readAscii(view, start, len) {
    var out = "";
    for (var i = 0; i < len && start + i < view.byteLength; i++) {
      var code = view.getUint8(start + i);
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out;
  }

  function readRat(view, off, le) {
    if (off + 8 > view.byteLength) return 0;
    var num = view.getUint32(off, le), den = view.getUint32(off + 4, le);
    return den ? num / den : 0;
  }

  function readIfd(view, tiffStart, ifdOff, le) {
    var map = {}, base = tiffStart + ifdOff;
    if (base + 2 > view.byteLength) return map;
    var count = view.getUint16(base, le);
    for (var i = 0; i < count; i++) {
      var p = base + 2 + i * 12;
      if (p + 12 > view.byteLength) break;
      var tag = view.getUint16(p, le);
      var type = view.getUint16(p + 2, le);
      var num = view.getUint32(p + 4, le);
      var valOff = view.getUint32(p + 8, le);
      map[tag] = { type: type, num: num, valOff: valOff, pos: p + 8 };
    }
    return map;
  }

  function parseExif(buf) {
    var view = new DataView(buf), res = { date: "", place: "" };
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xFFD8) return res;
    var off = 2;
    while (off + 4 < view.byteLength) {
      var marker = view.getUint16(off, false);
      off += 2;
      if (marker === 0xFFE1) {
        if (readAscii(view, off + 2, 4) !== "Exif") break;
        var tiff = off + 8;
        var le = view.getUint16(tiff, false) === 0x4949;
        var ifd0 = readIfd(view, tiff, view.getUint32(tiff + 4, le), le);

        var rawDate = "";
        if (ifd0[0x8769]) {
          var exifIfd = readIfd(view, tiff, ifd0[0x8769].valOff, le);
          var dt = exifIfd[0x9003] || exifIfd[0x9004];
          if (dt && dt.num >= 10) rawDate = readAscii(view, tiff + dt.valOff, dt.num);
        }
        if (!rawDate && ifd0[0x0132] && ifd0[0x0132].num >= 10) {
          rawDate = readAscii(view, tiff + ifd0[0x0132].valOff, ifd0[0x0132].num);
        }
        var m = rawDate.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})/);
        if (m) res.date = m[1] + "-" + m[2] + "-" + m[3];

        if (ifd0[0x8825]) {
          var gps = readIfd(view, tiff, ifd0[0x8825].valOff, le);
          if (gps[0x0002] && gps[0x0004]) {
            var latO = tiff + gps[0x0002].valOff, lngO = tiff + gps[0x0004].valOff;
            var lat = readRat(view, latO, le) + readRat(view, latO + 8, le) / 60 + readRat(view, latO + 16, le) / 3600;
            var lng = readRat(view, lngO, le) + readRat(view, lngO + 8, le) / 60 + readRat(view, lngO + 16, le) / 3600;
            var latRef = gps[0x0001] ? readAscii(view, gps[0x0001].pos, 2) : "N";
            var lngRef = gps[0x0003] ? readAscii(view, gps[0x0003].pos, 2) : "E";
            if (latRef === "S") lat = -lat;
            if (lngRef === "W") lng = -lng;
            res.place = matchCity(lat, lng);
          }
        }
        break;
      }
      if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) break;
      off += view.getUint16(off, false);
    }
    return res;
  }

  function resizeDataUrl(img, maxSide, quality) {
    var w = img.naturalWidth, h = img.naturalHeight;
    if (Math.max(w, h) > maxSide) {
      var scale = maxSide / Math.max(w, h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    var c = document.createElement("canvas");
    c.width = w; c.height = h;
    var g = c.getContext("2d");
    g.fillStyle = "#f6f2ea";
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    return c.toDataURL("image/jpeg", quality);
  }

  function processPhoto(file) {
    var metaPromise = file.arrayBuffer().then(parseExif).catch(function () { return { date: "", place: "" }; });
    var imgPromise = new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve({
          dataUrl: resizeDataUrl(img, 1600, 0.82),
          thumb: resizeDataUrl(img, 480, 0.78)
        });
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("IMAGE_READ_FAIL")); };
      img.src = url;
    });
    return Promise.all([metaPromise, imgPromise]).then(function (pair) {
      var meta = pair[0], imgs = pair[1];
      var d = file.lastModified ? new Date(file.lastModified) : new Date();
      var fallbackDate = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
      return {
        date: meta.date || fallbackDate,
        place: meta.place || "",
        dataUrl: imgs.dataUrl,
        thumb: imgs.thumb
      };
    });
  }

  window.ExifLite = {
    parseExif: parseExif,
    processPhoto: processPhoto,
    matchCity: matchCity,
    cities: CITIES.map(function (c) { return c[0]; })
  };
})();
