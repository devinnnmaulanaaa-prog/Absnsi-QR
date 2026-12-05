// ============================================================
// GANTI tulisan di bawah dengan URL Web App Apps Script (berakhiran /exec)
// ============================================================
var API_URL = 'https://script.google.com/macros/s/AKfycbyj3Ntid3bGSc2-1d8Wk2q5eRQxWnO-f5JyFGAHM3UStJQHgN_1ZDOiIU1-sJxXYVQP/exec';

(function () {
  'use strict';

  var TZ = 'Asia/Jakarta';
  var S = {
    guru: '',
    sesi: [],
    sesiAktif: null,      // sesi yang sedang dipilih
    absensiAktif: false,
    token: '',
    semuaSiswa: [],
    kameraNyala: false,
    stream: null,
    sedangKirim: false,
    terakhir: { kode: '', t: 0 },
    timerScan: null,
    timerPoll: null,
    timerHasil: null,
    kameraDitolak: false,
    kameraMemulai: false
  };
  var audioCtx = null;

  // ---------- Pembantu umum ----------
  function $(id) { return document.getElementById(id); }

  function esc(t) {
    return String(t === null || t === undefined ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Memanggil fungsi di Apps Script lewat internet (fetch)
  function panggil(nama, args, ok, gagal) {
    var gagalFn = gagal || function (e) {
      tampilInfo('merah', (e && e.message) ? e.message : 'Terjadi kesalahan koneksi.');
    };
    if (API_URL.indexOf('script.google.com') < 0) {
      gagalFn(new Error('API_URL di app.js belum diisi dengan URL Web App (/exec).'));
      return;
    }
    fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ fn: nama, args: args }),
      redirect: 'follow'
    }).then(function (res) {
      return res.text();
    }).then(function (teks) {
      try {
        return JSON.parse(teks);
      } catch (e) {
        throw new Error('Server tidak membalas dengan benar. Pastikan deploy diatur "Anyone" dan URL berakhiran /exec.');
      }
    }).then(function (data) {
      ok(data);
    }, function (e) {
      gagalFn(e && e.message === 'Failed to fetch' ? new Error('Tidak bisa terhubung ke server. Cek internet dan URL di app.js.') : e);
    });
  }

  function simpanLokal(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* diabaikan */ } }
  function ambilLokal(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }

  function tampilInfo(warna, teks) {
    var el = $('infoSesi');
    el.className = 'info ' + warna;
    el.innerHTML = teks;
    el.classList.remove('sembunyi');
  }

  function tanya(teks, onYa) {
    $('modalTeks').textContent = teks;
    $('modalLatar').classList.add('tampil');
    $('modalYa').onclick = function () { $('modalLatar').classList.remove('tampil'); onYa(); };
    $('modalBatal').onclick = function () { $('modalLatar').classList.remove('tampil'); };
  }

  // ---------- Tanggal & jam ----------
  function updateJam() {
    var n = new Date();
    $('tgl').textContent = n.toLocaleDateString('id-ID', {
      timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
    $('jam').textContent = n.toLocaleTimeString('id-ID', {
      timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).replace(/\./g, ':');
  }

  function tanggalHariIni() {
    return new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
  }

  function setChipStatus(aktif) {
    S.absensiAktif = aktif;
    var c = $('chipStatus');
    c.className = 'chip ' + (aktif ? 'buka' : 'tutup');
    c.textContent = aktif ? 'Absensi QR DIBUKA' : 'Absensi QR DITUTUP';
  }

  // ---------- Tab utama ----------
  function pindahTab(nama) {
    $('halGuru').classList.toggle('sembunyi', nama !== 'guru');
    $('halAdmin').classList.toggle('sembunyi', nama !== 'admin');
    $('tabGuru').classList.toggle('aktif', nama === 'guru');
    $('tabAdmin').classList.toggle('aktif', nama === 'admin');
    if (nama !== 'guru') matikanKamera();
    if (nama === 'admin' && S.token) muatStatusAdmin();
  }

  // ---------- Awal ----------
  function muatAwal() {
    panggil('apiAwal', [], function (r) {
      if (!r.ok) { tampilInfo('merah', esc(r.pesan)); return; }
      $('subJudul').textContent = (r.sekolah + ' ' + (r.periode ? '- ' + r.periode : '')).trim();
      setChipStatus(r.absensiAktif);
      var sel = $('pilihGuru');
      r.guru.forEach(function (g) {
        var o = document.createElement('option');
        o.value = g; o.textContent = g;
        sel.appendChild(o);
      });
      var simpan = ambilLokal('guruDipilih');
      if (simpan && r.guru.indexOf(simpan) >= 0) {
        sel.value = simpan;
        S.guru = simpan;
        muatSesi();
      }
    });
  }

  // ---------- Sesi guru ----------
  function muatSesi() {
    if (!S.guru) return;
    panggil('apiSesiGuru', [S.guru], function (r) {
      if (!r.ok) { tampilInfo('merah', esc(r.pesan)); return; }
      setChipStatus(r.absensiAktif);
      renderJadwal(r.jadwalHariIni);
      S.sesi = r.sesi;

      if (!r.absensiAktif) {
        sembunyiAbsen();
        tampilInfo('merah', '<b>Absensi QR sedang ditutup oleh admin.</b><br>Absensi baru bisa dilakukan setelah admin membukanya.');
        return;
      }
      if (r.istirahat) {
        sembunyiAbsen();
        tampilInfo('biru', 'Sekarang waktu <b>' + esc(r.istirahat) + '</b>. Absensi QR tidak diperlukan.');
        return;
      }
      if (!r.sesi.length) {
        sembunyiAbsen();
        var t = 'Anda tidak sedang mengajar saat ini.';
        if (r.berikutnya) {
          t += '<br>Sesi berikutnya: <b>' + esc(r.berikutnya.mapel) + '</b> ' + esc(r.berikutnya.kelas) +
            ' (JP ' + esc(r.berikutnya.jp) + ', ' + esc(r.berikutnya.jamMulai) + '-' + esc(r.berikutnya.jamSelesai) + ').';
        } else if (!r.jadwalHariIni.length) {
          t += '<br>Tidak ada jadwal mengajar untuk hari ' + esc(r.hari) + '.';
        } else {
          t += '<br>Semua jadwal mengajar hari ini sudah selesai.';
        }
        tampilInfo('abu', t);
        return;
      }

      // ada sesi aktif
      $('infoSesi').classList.add('sembunyi');
      var masihAda = null;
      if (S.sesiAktif) {
        r.sesi.forEach(function (x) {
          if (x.kelas === S.sesiAktif.kelas && x.jpMulai === S.sesiAktif.jpMulai) masihAda = x;
        });
      }
      S.sesiAktif = masihAda || r.sesi[0];
      renderPilihSesi();
      $('areaAbsen').classList.remove('sembunyi');
      muatSiswa();
      if (!S.kameraNyala && !S.kameraDitolak) nyalakanKamera();
    });
  }

  function sembunyiAbsen() {
    $('areaAbsen').classList.add('sembunyi');
    matikanKamera();
    S.sesiAktif = null;
  }

  function renderJadwal(list) {
    var el = $('jadwalHariIni');
    if (!list || !list.length) { el.textContent = 'Tidak ada jadwal mengajar hari ini.'; return; }
    el.innerHTML = list.map(function (s) {
      return '<div style="padding:6px 0;border-bottom:1px solid #f1f3f4">' +
        '<b>' + esc(s.jamMulai) + ' - ' + esc(s.jamSelesai) + '</b> &bull; JP ' + esc(s.jp) +
        ' &bull; ' + esc(s.kelas) + ' &bull; ' + esc(s.mapel) + '</div>';
    }).join('');
  }

  function renderPilihSesi() {
    var s = S.sesiAktif;
    $('sesiJudul').textContent = s.mapel + ' - ' + s.kelas;
    $('sesiMeta').textContent = 'JP ' + s.jp + ' | ' + s.jamMulai + ' - ' + s.jamSelesai + ' | ' + s.guru;
    var box = $('pilihSesi');
    if (S.sesi.length < 2) { box.innerHTML = ''; return; }
    box.innerHTML = S.sesi.map(function (x, i) {
      var aktif = (x.kelas === s.kelas && x.jpMulai === s.jpMulai) ? ' aktif' : '';
      return '<button class="' + aktif + '" data-i="' + i + '">' + esc(x.kelas) + ' - ' + esc(x.mapel) + '</button>';
    }).join('');
  }

  function muatSiswa() {
    var s = S.sesiAktif;
    if (!s) return;
    panggil('apiSiswaSesi', [S.guru, s.kelas, s.jpMulai], function (r) {
      if (!r.ok) {
        sembunyiAbsen();
        tampilInfo('kuning', esc(r.pesan));
        return;
      }
      renderSiswa(r);
    });
  }

  var URUT = ['Hadir', 'Izin', 'Sakit', 'Alfa', 'Cabut'];
  var HURUF = { Hadir: 'H', Izin: 'I', Sakit: 'S', Alfa: 'A', Cabut: 'C' };

  function renderSiswa(r) {
    var rk = r.rekap;
    $('rekapSesi').innerHTML = URUT.concat(['Belum']).map(function (k) {
      return '<span class="chip c-' + k + '">' + k + ': ' + (rk[k] || 0) + '</span>';
    }).join('');
    var html = r.siswa.map(function (s) {
      var tombol = URUT.map(function (k) {
        var on = s.status === k ? ' on ' + k : '';
        var dis = s.blokir ? ' disabled' : '';
        return '<button class="stat' + on + '" data-id="' + esc(s.id) + '" data-st="' + k + '"' + dis +
          ' title="' + k + '">' + HURUF[k] + '</button>';
      }).join('');
      var ket = '';
      if (s.blokir) ket = '<small style="color:#d93025">DIBLOKIR - hubungi admin</small>';
      else if (s.status) ket = '<small>' + esc(s.status) + ' (' + esc(s.metode) + ' ' + esc(s.waktu) + ')</small>';
      return '<div class="siswa"><span class="no">' + s.no + '</span>' +
        '<span class="nama">' + (s.blokir ? '&#128274; ' : '') + esc(s.nama) + ket + '</span>' +
        '<span class="tombol">' + tombol + '</span></div>';
    }).join('');
    $('listSiswa').innerHTML = html;
  }

  function absenManual(id, status) {
    var s = S.sesiAktif;
    if (!s) return;
    var kirim = function () {
      panggil('apiManual', [S.guru, s.kelas, s.jpMulai, id, status], function (r) {
        if (r.ok) { hasil('ok', r.pesan); } else { hasil('err', r.pesan); }
        muatSiswa();
      });
    };
    if (status === 'Alfa' || status === 'Cabut') {
      tanya('Tandai siswa ini ' + status + '? Siswa akan langsung DIBLOKIR dan hanya admin yang bisa membukanya.', kirim);
    } else {
      kirim();
    }
  }

  // ---------- Hasil scan ----------
  function hasil(jenis, teks) {
    var el = $('hasilScan');
    el.className = 'hasil-scan tampil ' + jenis;
    el.textContent = teks;
    bunyi(jenis === 'ok');
    clearTimeout(S.timerHasil);
    S.timerHasil = setTimeout(function () { el.classList.remove('tampil'); }, 5000);
  }

  function bunyi(ok) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!audioCtx) audioCtx = new AC();
        var o = audioCtx.createOscillator();
        var g = audioCtx.createGain();
        o.connect(g); g.connect(audioCtx.destination);
        o.frequency.value = ok ? 880 : 220;
        g.gain.value = 0.08;
        o.start();
        o.stop(audioCtx.currentTime + (ok ? 0.12 : 0.35));
      }
      if (navigator.vibrate) navigator.vibrate(ok ? 60 : [120, 60, 120]);
    } catch (e) { /* diabaikan */ }
  }

  // ---------- Kamera & scan ----------
  function nyalakanKamera() {
    if (!S.sesiAktif || S.kameraNyala || S.kameraMemulai) return;
    S.kameraMemulai = true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      S.kameraMemulai = false;
      S.kameraDitolak = true;
      hasil('warn', 'Browser tidak mendukung kamera. Gunakan tombol Foto QR.');
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then(function (stream) {
        S.stream = stream;
        var v = $('video');
        v.srcObject = stream;
        return v.play();
      })
      .then(function () {
        S.kameraNyala = true;
        S.kameraMemulai = false;
        $('kameraBox').classList.add('tampil');
        $('btnKamera').textContent = 'Matikan Kamera';
        $('btnKamera').className = 'btn merah';
        loopScan();
      })
      .catch(function (e) {
        S.kameraMemulai = false;
        S.kameraDitolak = true;
        matikanKamera();
        hasil('warn', 'Kamera tidak bisa dibuka (' + (e && e.name ? e.name : 'error') +
          '). Izinkan akses kamera, atau pakai tombol Foto QR.');
      });
  }

  function matikanKamera() {
    S.kameraNyala = false;
    clearTimeout(S.timerScan);
    if (S.stream) {
      S.stream.getTracks().forEach(function (t) { t.stop(); });
      S.stream = null;
    }
    var v = $('video');
    if (v) v.srcObject = null;
    $('kameraBox').classList.remove('tampil');
    $('btnKamera').textContent = 'Buka Kamera';
    $('btnKamera').className = 'btn hijau';
  }

  var kanvas = document.createElement('canvas');
  var ctx = kanvas.getContext('2d', { willReadFrequently: true });

  function loopScan() {
    if (!S.kameraNyala) return;
    var v = $('video');
    if (v.readyState >= 2 && v.videoWidth > 0) {
      var skala = Math.min(1, 640 / v.videoWidth);
      kanvas.width = Math.round(v.videoWidth * skala);
      kanvas.height = Math.round(v.videoHeight * skala);
      ctx.drawImage(v, 0, 0, kanvas.width, kanvas.height);
      var img = ctx.getImageData(0, 0, kanvas.width, kanvas.height);
      var qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (qr && qr.data) prosesKode(qr.data.trim());
    }
    S.timerScan = setTimeout(loopScan, 200);
  }

  function prosesKode(kode) {
    var sekarang = Date.now();
    if (!kode || S.sedangKirim) return;
    if (kode === S.terakhir.kode && sekarang - S.terakhir.t < 5000) return;
    S.terakhir = { kode: kode, t: sekarang };
    var s = S.sesiAktif;
    if (!s) { hasil('warn', 'Tidak ada sesi aktif.'); return; }
    S.sedangKirim = true;
    panggil('apiScan', [S.guru, s.kelas, s.jpMulai, kode], function (r) {
      S.sedangKirim = false;
      if (r.ok) hasil('ok', r.pesan);
      else hasil(r.tipe === 'duplikat' ? 'warn' : 'err', r.pesan);
      muatSiswa();
    }, function (e) {
      S.sedangKirim = false;
      hasil('err', (e && e.message) ? e.message : 'Gagal menghubungi server.');
    });
  }

  function bacaFoto(file) {
    if (!file) return;
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var skala = Math.min(1, 1000 / Math.max(img.width, img.height));
      kanvas.width = Math.round(img.width * skala);
      kanvas.height = Math.round(img.height * skala);
      ctx.drawImage(img, 0, 0, kanvas.width, kanvas.height);
      URL.revokeObjectURL(url);
      var data = ctx.getImageData(0, 0, kanvas.width, kanvas.height);
      var qr = jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
      if (qr && qr.data) {
        S.terakhir = { kode: '', t: 0 };
        prosesKode(qr.data.trim());
      } else {
        hasil('warn', 'QR tidak terbaca. Coba foto lebih dekat dan terang.');
      }
    };
    img.onerror = function () { hasil('err', 'Gambar tidak bisa dibuka.'); };
    img.src = url;
  }

  // ---------- Admin: login ----------
  function login() {
    var u = $('inUser').value;
    var p = $('inPass').value;
    var pesan = $('pesanLogin');
    pesan.classList.add('sembunyi');
    $('btnLogin').disabled = true;
    panggil('apiLogin', [u, p], function (r) {
      $('btnLogin').disabled = false;
      if (!r.ok) {
        pesan.textContent = r.pesan;
        pesan.classList.remove('sembunyi');
        return;
      }
      S.token = r.token;
      $('inPass').value = '';
      $('formLogin').classList.add('sembunyi');
      $('panelAdmin').classList.remove('sembunyi');
      muatStatusAdmin();
    }, function (e) {
      $('btnLogin').disabled = false;
      pesan.textContent = (e && e.message) ? e.message : 'Gagal menghubungi server.';
      pesan.classList.remove('sembunyi');
    });
  }

  function keluarAdmin() {
    var t = S.token;
    S.token = '';
    S.semuaSiswa = [];
    panggil('apiLogout', [t], function () { });
    $('panelAdmin').classList.add('sembunyi');
    $('formLogin').classList.remove('sembunyi');
  }

  function sesiHabis(r) {
    if (r && r.ok === false && /login ulang/i.test(r.pesan || '')) {
      keluarAdmin();
      $('pesanLogin').textContent = r.pesan;
      $('pesanLogin').classList.remove('sembunyi');
      return true;
    }
    return false;
  }

  function pindahSub(nama) {
    ['pengaturan', 'blokir', 'rekap', 'kartu'].forEach(function (n) {
      $('sub-' + n).classList.toggle('sembunyi', n !== nama);
    });
    var tombol = document.querySelectorAll('.sub-tabs button[data-sub]');
    for (var i = 0; i < tombol.length; i++) {
      tombol[i].classList.toggle('aktif', tombol[i].getAttribute('data-sub') === nama);
    }
    if (nama === 'pengaturan') muatStatusAdmin();
    if (nama === 'blokir') muatBlokir();
    if (nama === 'rekap' && !$('rkTanggal').value) $('rkTanggal').value = tanggalHariIni();
  }

  // ---------- Admin: pengaturan ----------
  function muatStatusAdmin() {
    panggil('apiAdminStatus', [S.token], function (r) {
      if (sesiHabis(r)) return;
      if (!r.ok) { $('statusAdmin').className = 'info merah'; $('statusAdmin').textContent = r.pesan; return; }
      setChipStatus(r.aktif);
      var el = $('statusAdmin');
      if (r.aktif) {
        el.className = 'info hijau';
        el.innerHTML = '<b>Absensi DIBUKA</b> untuk hari ini (' + esc(r.hari) + ', ' + esc(r.tanggal) + ').';
      } else {
        el.className = 'info merah';
        el.innerHTML = '<b>Absensi DITUTUP.</b> Siswa tidak akan menjadi alfa selama ditutup.';
      }
      el.innerHTML += '<br>Total siswa: ' + r.totalSiswa + ' | Sedang diblokir: ' + r.jumlahBlokir;
    });
  }

  function bukaTutup(buka) {
    var jalan = function () {
      panggil('apiAdminBukaTutup', [S.token, buka], function (r) {
        if (sesiHabis(r)) return;
        alertAdmin(r);
      });
    };
    if (buka) jalan();
    else tanya('Tutup absensi sekarang?', jalan);
  }

  function alertAdmin(r) {
    var el = $('statusAdmin');
    var warna = r.ok ? 'hijau' : 'merah';
    el.className = 'info ' + warna;
    el.textContent = r.pesan;
    setTimeout(function () { muatStatusAdmin(); }, 2500);
  }

  function prosesAlfa() {
    panggil('apiAdminProsesAlfa', [S.token], function (r) {
      if (sesiHabis(r)) return;
      alertAdmin(r);
    });
  }

  // ---------- Admin: blokir ----------
  function muatBlokir() {
    panggil('apiAdminSiswa', [S.token], function (r) {
      if (sesiHabis(r)) return;
      if (!r.ok) { $('listBlokir').textContent = r.pesan; return; }
      S.semuaSiswa = r.siswa;
      var terblokir = r.siswa.filter(function (s) { return s.blokir; });
      if (!terblokir.length) {
        $('listBlokir').innerHTML = '<div class="info hijau">Tidak ada siswa yang diblokir.</div>';
      } else {
        $('listBlokir').innerHTML = '<table class="tabel"><tr><th>Nama</th><th>Kelas</th><th>Alasan</th><th>Waktu</th><th></th></tr>' +
          terblokir.map(function (s) {
            return '<tr><td>' + esc(s.nama) + '</td><td>' + esc(s.kelas) + '</td><td>' + esc(s.alasan) +
              '</td><td>' + esc(s.waktu) + '</td><td><button class="btn kecil hijau" data-buka="' + esc(s.id) +
              '">Buka Blokir</button></td></tr>';
          }).join('') + '</table>';
      }
      $('selBlokir').innerHTML = r.siswa.filter(function (s) { return !s.blokir; }).map(function (s) {
        return '<option value="' + esc(s.id) + '">' + esc(s.kelas) + ' - ' + esc(s.nama) + '</option>';
      }).join('');
    });
  }

  function bukaBlokir(id) {
    panggil('apiAdminBukaBlokir', [S.token, id], function (r) {
      if (sesiHabis(r)) return;
      muatBlokir();
    });
  }

  function blokirManual() {
    var id = $('selBlokir').value;
    if (!id) return;
    tanya('Blokir siswa ini?', function () {
      panggil('apiAdminBlokirManual', [S.token, id, $('inAlasan').value], function (r) {
        if (sesiHabis(r)) return;
        $('inAlasan').value = '';
        muatBlokir();
      });
    });
  }

  // ---------- Admin: rekap ----------
  function muatRekap() {
    var tgl = $('rkTanggal').value;
    if (!tgl) { $('tabelRekap').textContent = 'Pilih tanggal dahulu.'; return; }
    $('tabelRekap').textContent = 'Memuat...';
    panggil('apiAdminRekap', [S.token, tgl, $('rkKelas').value], function (r) {
      if (sesiHabis(r)) return;
      if (!r.ok) { $('tabelRekap').textContent = r.pesan; return; }
      $('rekapAdmin').innerHTML = URUT.map(function (k) {
        return '<span class="chip c-' + k + '">' + k + ': ' + (r.ringkas[k] || 0) + '</span>';
      }).join('');
      if (!r.data.length) { $('tabelRekap').innerHTML = '<div class="info abu">Belum ada data pada tanggal ini.</div>'; return; }
      $('tabelRekap').innerHTML = '<table class="tabel"><tr><th>Kelas</th><th>JP</th><th>Mapel</th><th>Nama</th><th>Status</th><th>Metode</th></tr>' +
        r.data.map(function (a) {
          var opsi = URUT.map(function (k) {
            return '<option value="' + k + '"' + (a.status === k ? ' selected' : '') + '>' + k + '</option>';
          }).join('');
          return '<tr><td>' + esc(a.kelas) + '</td><td>' + esc(a.jp) + '</td><td>' + esc(a.mapel) +
            '</td><td>' + esc(a.nama) + '</td><td><select class="ubah-status" data-baris="' + a.baris +
            '" data-lama="' + esc(a.status) + '" style="padding:4px">' + opsi + '</select></td><td>' +
            esc(a.metode) + '</td></tr>';
        }).join('') + '</table>';
    });
  }

  function ubahStatus(sel) {
    var baris = sel.getAttribute('data-baris');
    var baru = sel.value;
    var lama = sel.getAttribute('data-lama');
    var kirim = function () {
      panggil('apiAdminUbahStatus', [S.token, baris, baru], function (r) {
        if (sesiHabis(r)) return;
        muatRekap();
      });
    };
    if (baru === 'Alfa' || baru === 'Cabut') {
      tanya('Ubah menjadi ' + baru + '? Siswa akan diblokir.', kirim);
      sel.value = lama;
    } else {
      kirim();
    }
  }

  // ---------- Admin: kartu QR ----------
  function buatKartu() {
    var kelas = $('kqKelas').value;
    var pakai = function (daftar) {
      var area = $('areaKartu');
      area.innerHTML = '';
      daftar.filter(function (s) { return kelas === 'SEMUA' || s.kelas === kelas; })
        .forEach(function (s) {
          var k = document.createElement('div');
          k.className = 'kartu-qr';
          var q = document.createElement('div');
          q.className = 'qr';
          var nm = document.createElement('div');
          nm.className = 'nm';
          nm.textContent = s.nama;
          var kl = document.createElement('div');
          kl.className = 'kl';
          kl.textContent = s.kelas + ' | No. ' + s.no + ' | ' + s.id;
          k.appendChild(q); k.appendChild(nm); k.appendChild(kl);
          area.appendChild(k);
          new QRCode(q, { text: s.kode, width: 130, height: 130, correctLevel: QRCode.CorrectLevel.M });
        });
    };
    if (S.semuaSiswa.length) { pakai(S.semuaSiswa); return; }
    panggil('apiAdminSiswa', [S.token], function (r) {
      if (sesiHabis(r)) return;
      if (!r.ok) { $('areaKartu').textContent = r.pesan; return; }
      S.semuaSiswa = r.siswa;
      pakai(r.siswa);
    });
  }

  function cetak() {
    try { window.print(); } catch (e) { /* diabaikan */ }
  }

  // ---------- Pasang event ----------
  function pasang() {
    document.querySelector('.tabs').addEventListener('click', function (e) {
      var t = e.target.getAttribute('data-tab');
      if (t) pindahTab(t);
    });

    $('pilihGuru').addEventListener('change', function () {
      S.guru = this.value;
      S.sesiAktif = null;
      simpanLokal('guruDipilih', S.guru);
      sembunyiAbsen();
      if (S.guru) muatSesi();
      else tampilInfo('abu', 'Pilih nama guru untuk melihat sesi mengajar Anda.');
    });

    $('pilihSesi').addEventListener('click', function (e) {
      var i = e.target.getAttribute('data-i');
      if (i === null) return;
      S.sesiAktif = S.sesi[parseInt(i, 10)];
      renderPilihSesi();
      muatSiswa();
    });

    $('listSiswa').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button.stat') : null;
      if (!b || b.disabled) return;
      absenManual(b.getAttribute('data-id'), b.getAttribute('data-st'));
    });

    $('btnKamera').addEventListener('click', function () {
      if (S.kameraNyala) { S.kameraDitolak = true; matikanKamera(); }
      else { S.kameraDitolak = false; nyalakanKamera(); }
    });
    $('btnFoto').addEventListener('click', function () { $('inputFoto').click(); });
    $('inputFoto').addEventListener('change', function () {
      bacaFoto(this.files && this.files[0]);
      this.value = '';
    });

    $('btnLogin').addEventListener('click', login);
    $('inPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') login(); });
    $('btnLogout').addEventListener('click', keluarAdmin);
    document.querySelector('.sub-tabs').addEventListener('click', function (e) {
      var s = e.target.getAttribute('data-sub');
      if (s) pindahSub(s);
    });
    $('btnBuka').addEventListener('click', function () { bukaTutup(true); });
    $('btnTutup').addEventListener('click', function () { bukaTutup(false); });
    $('btnProsesAlfa').addEventListener('click', prosesAlfa);
    $('btnBlokirManual').addEventListener('click', blokirManual);
    $('listBlokir').addEventListener('click', function (e) {
      var id = e.target.getAttribute('data-buka');
      if (id) bukaBlokir(id);
    });
    $('btnRekap').addEventListener('click', muatRekap);
    $('tabelRekap').addEventListener('change', function (e) {
      if (e.target.classList.contains('ubah-status')) ubahStatus(e.target);
    });
    $('btnBuatKartu').addEventListener('click', buatKartu);
    $('btnCetak').addEventListener('click', cetak);
  }

  // ---------- Mulai ----------
  pasang();
  updateJam();
  setInterval(updateJam, 1000);
  muatAwal();
  // Segarkan sesi & daftar siswa tiap 20 detik saat halaman guru terlihat
  S.timerPoll = setInterval(function () {
    if (!$('halGuru').classList.contains('sembunyi') && S.guru && !S.sedangKirim) muatSesi();
  }, 20000);
})();
