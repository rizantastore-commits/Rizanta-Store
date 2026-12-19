/* ═══════════════════════════════════════════════════════════════
   RIZANTA STORE — Google Apps Script backend (VERSI AMAN + AKUN MEMBER)
   [+ tersambung ke Maintenance.gs — lihat tanda "← MAINTENANCE"]
   [+ tersambung ke Tambahan.gs (stok bawaan + S&K akun) — lihat tanda "← TAMBAHAN"]
   [+ HARGA CORET: kolom "harga_asli" di sheet Produk — lihat tanda "← HARGA CORET"]
  
   SETUP (sekali saja) — Project Settings → Script Properties:
     ADMIN_PASSWORD     = password admin (BARU, panjang, jangan sama dgn yg lama)
     GROQ_API_KEY       = key Groq BARU (key lama anggap bocor)
     ONESIGNAL_APP_ID   = App ID OneSignal
     ONESIGNAL_API_KEY  = REST API Key OneSignal
     ADMIN_HP           = nomor WA akun admin (boleh banyak, pisah koma). Akun member dgn nomor ini
                          akan melihat tombol "Panel Admin". Panel tetap butuh password admin.
   (MEMBER_SECRET dibuat otomatis, tidak perlu diisi.)
   Lalu: jalankan setupPengingatHarian sekali, dan Deploy → New version.
   Kalau admin terkunci (10x salah password): jalankan bukaKunciAdmin dari editor.
   Kalau member lupa password: sekarang bisa langsung dari panel admin → tab 👥 Member.
   (resetPasswordMember di editor tetap ada sebagai cadangan.)

   ORDER OTOMATIS: lihat file Otomatis.gs (butuh CASAKU_LICENSE_KEY, CASAKU_QR_ID, CASAKU_PACKAGES).
   MAINTENANCE   : lihat file Maintenance.gs (riwayat member + tab 🧰 Maintenance admin).
   TAMBAHAN      : lihat file Tambahan.gs (stok bawaan WA + deskripsi/S&K per akun).
═══════════════════════════════════════════════════════════════ */

const SITE_URL = 'https://rizantastore.online';
const TZ = 'Asia/Jakarta';

// Aksi yang BOLEH dilakukan publik (pelanggan). Selain ini WAJIB password admin.
const PUBLIC_WRITE = {
  testi_pending: ['add'], chatlog: ['add'], visitor: ['ping'],
  klaim: ['add'], kabari: ['add'], ai: ['chat'],
  member: ['register', 'login', 'profile', 'passwd', 'link'],      // ← MAINTENANCE: tambah 'link'
  deposit: ['create'],                                             // ← DEPOSIT
  spin: ['play', 'redeem']                                         // ← SPIN
};
// Sheet yang boleh dibaca publik. Selain ini WAJIB password admin.
const PUBLIC_READ = ['produk','testimoni','iklan','musik','banner','promo','video',
                     'running_text','galeri_testi','pengumuman','changelog'];
const READ_MAP = {
  produk:'Produk', testimoni:'Testimoni', iklan:'Iklan', musik:'Musik', chatlog:'ChatLog',
  banner:'Banner', promo:'Promo', orders:'Orders', testi_pending:'TestiPending', video:'Video',
  running_text:'RunningText', adminlog:'AdminLog', galeri_testi:'GaleriTesti',
  akun_snk:'AkunSnk', pengumuman:'Pengumuman', changelog:'Changelog'
};

const today_ = () => new Date().toISOString().split('T')[0];

/* ───────────────────────── POST ───────────────────────── */
function doPost(e) {
  const hook = autoPostHook_(e); if (hook) return hook;   // ← ORDER OTOMATIS (baris tambahan 1)
  let data;
  try { data = JSON.parse(e.postData.contents); }
  catch (err) { return jsonOut({ status: 'error', message: 'Request tidak valid' }); }

  const key = data.sheet || 'orders';
  const pub = PUBLIC_WRITE[key];
  const isPublic = pub && pub.indexOf(data.action) !== -1;
  if (!isPublic && !isAdmin_(data.pass)) return jsonOut({ status: 'error', message: 'Unauthorized' });

  if (key === 'ai') return aiProxy_(data);
  if (key === 'member') return memberPost_(data);
  if (key === 'member_admin') return memberAdminPost_(data);   // sudah lolos cek admin di atas
  if (key === 'maint') return maintPost_(data);                // ← MAINTENANCE (sudah lolos cek admin di atas)
  if (key === 'deposit') return depositPost_(data);              // ← DEPOSIT
  if (key === 'deposit_admin') return depositAdminPost_(data);   // ← DEPOSIT (sudah lolos cek admin di atas)
  if (key === 'spin') return spinPost_(data);                    // ← SPIN
  if (key === 'spin_admin') return spinAdminPost_(data);         // ← SPIN (sudah lolos cek admin)

  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (x) { return jsonOut({ status: 'error', message: 'Server sibuk, coba lagi' }); }
  try {
    return handlePost_(data);
  } catch (err) {
    return jsonOut({ status: 'error', message: err.message });
  } finally {
    lock.releaseLock();
  }
}

const SIMPLE = {
  testimoni:     { name:'Testimoni',    headers:['nama','rating','produk','pesan','tanggal'],
                   row: d => [d.nama, d.rating || 5, d.produk || '', d.pesan, d.tanggal || today_()] },
  testi_pending: { name:'TestiPending', headers:['nama','rating','produk','pesan','tanggal'],
                   row: d => [safe_(String(d.nama||'').slice(0,60)),
                              Math.max(1, Math.min(5, parseInt(d.rating) || 5)),
                              safe_(String(d.produk||'').slice(0,80)),
                              safe_(String(d.pesan||'').slice(0,600)), today_()] },
  iklan:         { name:'Iklan',  headers:['judul','deskripsi','link','ctateks','status','gambar'],
                   row: d => [d.judul||'', d.deskripsi||'', d.link||'', d.ctateks||'Lihat Selengkapnya →', d.status||'aktif', d.gambar||''] },
  banner:        { name:'Banner', headers:['judul','deskripsi','link','ctateks','status','gambar'],
                   row: d => [d.judul||'', d.deskripsi||'', d.link||'', d.ctateks||'Lihat Selengkapnya →', d.status||'aktif', d.gambar||''] },
  musik:         { name:'Musik',  headers:['judul','artis','url','status'],
                   row: d => [d.judul||'', d.artis||'', d.url||'', d.status||'aktif'] },
  video:         { name:'Video',  headers:['url','judul','status'],
                   row: d => [d.url||'', d.judul||'', d.status||'aktif'] },
  pengumuman:    { name:'Pengumuman', headers:['judul','isi','tanggal','link','status'],
                   row: d => [d.judul||'', d.isi||'', d.tanggal||today_(), d.link||'', d.status||'aktif'] },
  promo:         { name:'Promo', headers:['kode','nama','jenis','nilai','minorder','batas','exp','status','aplikasi'],
                   migrate: sh => {
                     const h = sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0];
                     if (!h.includes('aplikasi')) sh.getRange(1, sh.getLastColumn()+1).setValue('aplikasi');
                   },
                   row: d => [(d.kode||'').toUpperCase(), d.nama||'', d.jenis||'persen', d.nilai||'', d.minorder||'0', d.batas||'0', d.exp||'', d.status||'aktif', d.aplikasi||''] },
  changelog:     { name:'Changelog', headers:['versi','tanggal','judul','isi','tipe','status'],
                   row: d => [safe_(String(d.versi||'').slice(0,20)), String(d.tanggal||today_()).slice(0,10),
                              safe_(String(d.judul||'').slice(0,120)), safe_(String(d.isi||'').slice(0,2000)),
                              ['baru','peningkatan','perbaikan','keamanan'].indexOf(d.tipe) > -1 ? d.tipe : 'baru',
                              d.status || 'aktif'] },
  running_text:  { name:'RunningText', headers:['teks','status'],
                   row: d => [d.teks||'', d.status||'aktif'] }
};

function handlePost_(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const key = data.sheet || 'orders';

  // ── ORDERS ──
  if (key === 'orders') {
    const sheet = ss.getSheetByName('Orders');
    const lastCol = sheet.getLastColumn();
    const headers = lastCol > 0 ? sheet.getRange(1,1,1,lastCol).getValues()[0] : [];
    const hl = headers.map(h => h.toString().toLowerCase().trim());
    if (!hl.includes('status')) sheet.getRange(1, sheet.getLastColumn()+1).setValue('status');
    if (!hl.includes('tgl_refund')) sheet.getRange(1, sheet.getLastColumn()+1).setValue('tgl_refund');

    if (data.action === 'add') {
      const newRow = sheet.getLastRow() + 1;
      sheet.appendRow([data.resi, data.nama, data.hp || '', data.app, data.email, data.password,
        data.mulai, data.selesai, data.catatan || '', data.status || 'aktif', data.tgl_refund || '']);
      const c = sheet.getRange(newRow, 3); c.setNumberFormat('@'); c.setValue(data.hp || '');
    }
    if (data.action === 'delete') {
      const rows = sheet.getDataRange().getValues();
      for (let i = 1; i < rows.length; i++) if (rows[i][0] === data.resi) { sheet.deleteRow(i+1); break; }
    }
  }

  // ── PRODUK ──
  if (key === 'produk') {
    const sheet = ss.getSheetByName('Produk');
    const lc = sheet.getLastColumn();
    const hp = (lc > 0 ? sheet.getRange(1,1,1,lc).getValues()[0] : []).map(h => h.toString().toLowerCase().trim());
    if (!hp.includes('tipe')) sheet.getRange(1, sheet.getLastColumn()+1).setValue('tipe');
    if (!hp.includes('bundle')) sheet.getRange(1, sheet.getLastColumn()+1).setValue('bundle');
    if (!hp.includes('harga_asli')) sheet.getRange(1, sheet.getLastColumn()+1).setValue('harga_asli');   // ← HARGA CORET

    // kolom harga_asli dicari lewat nama header, jadi aman walau urutan kolom berubah   ← HARGA CORET
    const hdr = sheet.getRange(1,1,1,sheet.getLastColumn()).getValues()[0].map(h => h.toString().toLowerCase().trim());
    const colAsli = hdr.indexOf('harga_asli') + 1;
    const setAsli = (row) => {
      const c = sheet.getRange(row, colAsli);
      c.setNumberFormat('@'); c.setValue(safe_(String(data.harga_asli || '').trim().slice(0, 60)));
    };

    const prodRow = () => [data.id, data.emoji, data.nama, data.harga, data.kategori, data.deskripsi,
      (data.fitur || []).join('|'), data.stok !== undefined ? data.stok : '', data.tipe || '', (data.bundle || []).join('|')];

    if (data.action === 'add') { sheet.appendRow(prodRow()); setAsli(sheet.getLastRow()); }   // ← HARGA CORET
    if (data.action === 'edit') {
      const rows = sheet.getDataRange().getValues();
      for (let i = 1; i < rows.length; i++) {
        if (rows[i][0] === data.id) {
          const oldStok = rows[i][7];
          sheet.getRange(i+1, 1, 1, 10).setValues([prodRow()]);
          setAsli(i+1);                                                                              // ← HARGA CORET
          const oldN = parseInt(oldStok), newN = parseInt(data.stok);
          if (oldStok !== '' && oldN === 0 && !isNaN(newN) && newN > 0) {
            try { notifRestock_(ss, data.id, data.nama); } catch (errR) {}
          }
          break;
        }
      }
    }
    if (data.action === 'delete') {
      const rows = sheet.getDataRange().getValues();
      for (let i = 1; i < rows.length; i++) if (rows[i][0] === data.id) { sheet.deleteRow(i+1); break; }
    }
    produkDasarHook_(ss, data);   // ← TAMBAHAN: samakan lagi stok produk otomatis (stok bawaan)
  }

  // ── Sheet sederhana (add / delete by idx) ──
  if (SIMPLE[key]) {
    const cfg = SIMPLE[key];
    let sheet = ss.getSheetByName(cfg.name);
    if (!sheet) {
      sheet = ss.insertSheet(cfg.name);
      sheet.appendRow(cfg.headers);
      sheet.getRange(1,1,1,cfg.headers.length).setFontWeight('bold');
    } else if (cfg.migrate) cfg.migrate(sheet);

    if (key === 'testi_pending' && data.action === 'add' && !rateLimit_('testi', 5, 60)) {
      return jsonOut({ status: 'error', message: 'Terlalu banyak, coba lagi nanti' });
    }
    if (data.action === 'add') sheet.appendRow(cfg.row(data));
    if (data.action === 'delete') deleteByIdx_(sheet, data.idx);

    // running_text: simpan pengaturan ke Config
    if (key === 'running_text' && data.action === 'set_settings') {
      const cfgSheet = getOrCreateSheet_(ss, 'Config', ['key','value']);
      if (data.rt_status !== undefined) upsertConfig_(cfgSheet, 'rt_status', data.rt_status);
      if (data.rt_speed  !== undefined) upsertConfig_(cfgSheet, 'rt_speed',  data.rt_speed);
      if (data.rt_style  !== undefined) upsertConfig_(cfgSheet, 'rt_style',  data.rt_style);
    }
  }

  // ── AKUN & S&K ──
  if (key === 'akun_snk') {
    const sheet = getOrCreateSheet_(ss, 'AkunSnk', ['app','appnama','email','password','catatan','snk',
      'extra1_label','extra1_value','extra2_label','extra2_value','extra3_label','extra3_value','updated']);
    if (data.action === 'add') {
      const newRow = sheet.getLastRow() + 1;
      sheet.appendRow([data.app||'', data.appnama||'', data.email||'', data.password||'', data.catatan||'', data.snk||'',
        data.extra1_label||'', data.extra1_value||'', data.extra2_label||'', data.extra2_value||'',
        data.extra3_label||'', data.extra3_value||'', data.updated || new Date().toISOString()]);
      sheet.getRange(newRow, 3, 1, 2).setNumberFormat('@');
    }
    if (data.action === 'delete') deleteByIdx_(sheet, data.idx);
  }

  // ── CONFIG (admin saja) ──
  if (key === 'config' && data.action === 'set') {
    const sheet = getOrCreateSheet_(ss, 'Config', ['key','value']);
    upsertConfig_(sheet, data.key, data.value);
  }

  // ── CHATLOG (publik: add) ──
  if (key === 'chatlog' && data.action === 'add') {
    if (!rateLimit_('chatlog', 60, 60)) return jsonOut({ status: 'ok' });
    const sheet = getOrCreateSheet_(ss, 'ChatLog', ['tanggal','jam','pertanyaan','sumber','topik']);
    sheet.appendRow([today_(), safe_(String(data.jam||'').slice(0,20)), safe_(String(data.pertanyaan||'').slice(0,500)),
      safe_(String(data.sumber||'').slice(0,50)), safe_(String(data.topik||'').slice(0,80))]);
  }

  // ── ADMIN LOG ──
  if (key === 'adminlog') {
    const sheet = getOrCreateSheet_(ss, 'AdminLog', ['waktu','aksi','detail']);
    if (data.action === 'add') sheet.appendRow([data.waktu || new Date().toISOString(), data.aksi||'', data.detail||'']);
    if (data.action === 'clear') { const lr = sheet.getLastRow(); if (lr > 1) sheet.deleteRows(2, lr-1); }
  }

  // ── GALERI TESTI ──
  if (key === 'galeri_testi') {
    const sheet = getOrCreateSheet_(ss, 'GaleriTesti', ['imgUrl','caption','tanggal']);
    if (data.action === 'add') sheet.appendRow([data.imgUrl||'', data.caption||'', data.tanggal || today_()]);
    if (data.action === 'delete') deleteByIdx_(sheet, data.idx);
    if (data.action === 'move') {
      const idx = parseInt(data.idx);
      if (isNaN(idx)) return jsonOut({ status: 'error', message: 'idx invalid' });
      const rowA = idx + 2, rowB = data.dir === 'up' ? rowA - 1 : rowA + 1;
      const lastRow = sheet.getLastRow();
      if (rowA < 2 || rowB < 2 || rowA > lastRow || rowB > lastRow) return jsonOut({ status: 'ok' });
      const cc = sheet.getLastColumn();
      const vA = sheet.getRange(rowA,1,1,cc).getValues(), vB = sheet.getRange(rowB,1,1,cc).getValues();
      sheet.getRange(rowA,1,1,cc).setValues(vB);
      sheet.getRange(rowB,1,1,cc).setValues(vA);
    }
  }

  // ── VISITOR (publik: ping) ──
  if (key === 'visitor' && data.action === 'ping') {
    const id = String(data.id || '');
    if (!/^[A-Za-z0-9_\-]{6,50}$/.test(id)) return jsonOut({ status: 'ok' });
    const sheet = getOrCreateSheet_(ss, 'Visitor', ['id','lastseen','page','firstseen']);
    const now = Date.now();
    const page = safe_(String(data.page || '').slice(0, 80));
    const rows = sheet.getDataRange().getValues();
    let found = false;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][0] === id) {
        sheet.getRange(i+1, 2, 1, 2).setValues([[now, page]]);
        found = true; break;
      }
    }
    if (!found && sheet.getLastRow() < 3000) sheet.appendRow([id, now, page, now]);
    if (Math.random() < 0.1) {
      const staleBefore = now - 24*60*60*1000;
      const all = sheet.getDataRange().getValues();
      for (let i = all.length - 1; i >= 1; i--) if (Number(all[i][1]) < staleBefore) sheet.deleteRow(i+1);
    }
  }

  // ── KLAIM GARANSI (publik: add) ──
  if (key === 'klaim' && data.action === 'add') {
    const sheet = getOrCreateSheet_(ss, 'Klaim',
      ['id','tanggal','resi','nama','hp','app','jenis','deskripsi','status','balasan','updated']);
    const resi = String(data.resi || '').trim().toUpperCase();
    const order = resi ? getOrder_(ss, resi) : null;
    if (!order) return jsonOut({ status: 'error', message: 'Resi tidak ditemukan' });

    const cache = CacheService.getScriptCache();
    if (cache.get('kl_' + resi)) return jsonOut({ status: 'error', message: 'Tunggu sebentar' });
    cache.put('kl_' + resi, '1', 30);

    const id = 'KL' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random()*1000);
    const newRow = sheet.getLastRow() + 1;
    // nama & HP diambil dari ORDER di server, bukan dari input klien
    sheet.appendRow([id, new Date().toISOString(), resi, safe_(order.nama), '',
      safe_(String(data.app || order.app || '').slice(0,80)), safe_(String(data.jenis||'').slice(0,60)),
      safe_(String(data.deskripsi || '').slice(0, 1000)), 'baru', '', '']);
    const hpCell = sheet.getRange(newRow, 5);
    hpCell.setNumberFormat('@'); hpCell.setValue(normalizeHp_(order.hp));

    try {
      MailApp.sendEmail(Session.getEffectiveUser().getEmail(), '🛠️ Klaim garansi baru #' + id,
        'Resi: ' + resi + '\nAplikasi: ' + (order.app || '-') + '\nPelanggan: ' + (order.nama || '-') +
        '\nMasalah: ' + (data.jenis || '-') + '\n\n' + String(data.deskripsi || '').slice(0, 1000) +
        '\n\nBuka web → Admin → tab "Notif & Klaim" untuk membalas.');
    } catch (errM) {}
    return jsonOut({ status: 'ok', id: id });
  }

  // ── KABARI SAYA (publik: add) ──
  if (key === 'kabari' && data.action === 'add') {
    if (!rateLimit_('kabari', 10, 60)) return jsonOut({ status: 'error', message: 'Terlalu banyak, coba lagi nanti' });
    const sheet = getOrCreateSheet_(ss, 'Kabari', ['tanggal','produk_id','produk','hp','nama','status']);
    const pid = String(data.produk_id || '').trim().slice(0, 60);
    if (!pid) return jsonOut({ status: 'error', message: 'produk_id kosong' });
    const hp = normalizeHp_(data.hp);
    if (hp && !/^0\d{8,14}$/.test(hp)) return jsonOut({ status: 'error', message: 'Nomor tidak valid' });
    if (hp) {
      const rows = sheet.getDataRange().getValues();
      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][1]) === pid && normalizeHp_(rows[i][3]) === hp && String(rows[i][5]) === 'menunggu') {
          return jsonOut({ status: 'ok', dedupe: true });
        }
      }
    }
    const newRow = sheet.getLastRow() + 1;
    sheet.appendRow([new Date().toISOString(), pid, safe_(String(data.produk||'').slice(0,100)), '',
      safe_(String(data.nama||'').slice(0,60)), 'menunggu']);
    const c = sheet.getRange(newRow, 4); c.setNumberFormat('@'); c.setValue(hp);
  }

  return jsonOut({ status: 'ok' });
}

/* ───────────────────────── GET ───────────────────────── */
function doGet(e) {
  try {
    const hk = autoGetHook_(e); if (hk) return hk;   // ← ORDER OTOMATIS (baris tambahan 2)
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const p = e.parameter || {};
    const sheetKey = p.sheet || '';

    // ── cek password admin (dengan lockout) ──
    if (sheetKey === 'password' && p.action === 'cek') return jsonOut({ valid: isAdmin_(p.pass) });

    // ── baca config (key rahasia diblokir untuk publik) ──
    if (sheetKey === 'config' && p.action === 'get') {
      const k = String(p.key || '');
      if (/key|pass|secret|token|api/i.test(k) && !isAdmin_(p.pass)) return jsonOut({ value: '' });
      const sh = ss.getSheetByName('Config');
      if (!sh) return jsonOut({ value: '' });
      const row = sh.getDataRange().getValues().find(r => r[0] === k);
      return jsonOut({ value: row ? row[1].toString() : '' });
    }

    // ── hitung pengunjung online ──
    if (sheetKey === 'visitor' && p.action === 'count') {
      const sh = ss.getSheetByName('Visitor');
      if (!sh) return jsonOut({ online: 0 });
      const rows = sh.getDataRange().getValues(), now = Date.now();
      let online = 0;
      for (let i = 1; i < rows.length; i++) if (now - Number(rows[i][1]) <= 45000) online++;
      return jsonOut({ online: online });
    }

    // ── CEK RESI (publik): hanya mengembalikan SATU order milik resi tsb ──
    if (sheetKey === 'orders' && p.action === 'cek') {
      if (!rateLimit_('cek', 40, 60)) return jsonOut({ error: 'Terlalu banyak percobaan, coba lagi sebentar' });
      const resi = String(p.resi || '').trim().toUpperCase();
      if (!resi) return jsonOut([]);
      const o = getOrder_(ss, resi);
      if (o) o.snk = autoSnk_(resi);   // ← TAMBAHAN: deskripsi / S&K akun
      return jsonOut(o ? [o] : []);
    }

    // ── KLAIM ──
    if (sheetKey === 'klaim') {
      const act = p.action, sh = ss.getSheetByName('Klaim');
      if (act === 'cek') {
        const resi = String(p.resi || '').trim().toUpperCase();
        if (!sh || !resi) return jsonOut([]);
        if (!rateLimit_('klcek', 40, 60)) return jsonOut([]);
        return jsonOut(readSheet_(sh).filter(r => String(r.resi).toUpperCase() === resi)
          .map(r => ({ id: r.id, tanggal: r.tanggal, jenis: r.jenis, status: r.status, balasan: r.balasan })));
      }
      if (act === 'list' || act === 'update') {
        if (!isAdmin_(p.pass)) return jsonOut({ error: 'Password admin salah' });
        if (!sh) return jsonOut([]);
        if (act === 'list') return jsonOut(readSheet_(sh));
        const id = String(p.id || '');
        const status = String(p.status || 'baru').toLowerCase();
        const balasan = String(p.balasan || '').slice(0, 500);
        if (['baru','diproses','selesai','ditolak'].indexOf(status) === -1) return jsonOut({ error: 'Status tidak valid' });
        const rows = sh.getDataRange().getValues();
        for (let i = 1; i < rows.length; i++) {
          if (String(rows[i][0]) === id) {
            const oldStatus = String(rows[i][8]), oldBalasan = String(rows[i][9]);
            sh.getRange(i+1, 9, 1, 3).setValues([[status, safe_(balasan), new Date().toISOString()]]);
            if (status !== oldStatus || balasan !== oldBalasan) {
              const label = { baru:'Menunggu', diproses:'Sedang diproses', selesai:'Selesai', ditolak:'Ditolak' }[status];
              const hp = normalizeHp_(rows[i][4]);
              if (hp) {
                const ids = [hp]; if (hp.charAt(0) !== '0') ids.push('0' + hp);
                sendPush_({ include_aliases: { external_id: ids } }, '🛠️ Update klaim garansi #' + id,
                  label + (balasan ? ' — ' + balasan : ''), SITE_URL + '/?resi=' + encodeURIComponent(rows[i][2]));
              }
            }
            return jsonOut({ ok: true });
          }
        }
        return jsonOut({ error: 'Klaim tidak ditemukan' });
      }
      return jsonOut([]);
    }

    // ── KABARI (admin) ──
    if (sheetKey === 'kabari') {
      if (p.action !== 'list') return jsonOut([]);
      if (!isAdmin_(p.pass)) return jsonOut({ error: 'Password admin salah' });
      const sh = ss.getSheetByName('Kabari');
      return jsonOut(sh ? readSheet_(sh) : []);
    }

    // ── PENGUMUMAN: kirim push (admin) ──
    if (sheetKey === 'pengumuman' && p.action === 'kirim') {
      if (!isAdmin_(p.pass)) return jsonOut({ error: 'Password admin salah' });
      const judul = String(p.judul || '').trim().slice(0, 100);
      const isi = String(p.isi || '').trim().slice(0, 300);
      const link = String(p.link || '').trim();
      if (!judul || !isi) return jsonOut({ error: 'Judul dan isi wajib diisi' });
      const sh = getOrCreateSheet_(ss, 'Pengumuman', ['judul','isi','tanggal','link','status']);
      sh.appendRow([safe_(judul), safe_(isi), today_(), safe_(link), 'aktif']);
      const r = sendPushAll_(judul, isi, /^https?:\/\//i.test(link) ? link : SITE_URL);
      return jsonOut(r.ok ? { ok: true, recipients: r.recipients } : { error: r.error });
    }

    // ── MEMBER (admin): daftar semua member terdaftar ──
    if (sheetKey === 'member_admin') {
      if (!isAdmin_(p.pass)) return jsonOut({ error: 'Password admin salah' });
      if (p.action === 'list') return memberAdminList_();
      return jsonOut([]);
    }

    // ── DEPOSIT (saldo & mutasi member / admin) ──
    if (sheetKey === 'deposit') return depositGet_(p);             // ← DEPOSIT

    // ── SPIN (spin wheel member / admin) ──
    if (sheetKey === 'spin') return spinGet_(p);                   // ← SPIN

    // ── MEMBER (data akun + pesanan + riwayat transaksi milik sendiri) ──
    if (sheetKey === 'member') return memberGet2_(p);          // ← MAINTENANCE (dulu: memberGet_)

    // ── BACA DATA ──
    const sheetName = READ_MAP[sheetKey];
    if (!sheetName) return jsonOut([]);                       // sheet tidak dikenal → kosong (BUKAN Orders)
    if (PUBLIC_READ.indexOf(sheetKey) === -1 && !isAdmin_(p.pass)) {
      return jsonOut({ error: 'Unauthorized' });
    }
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) return jsonOut([]);
    return jsonOut(readSheet_(sheet, p.fmt === 'display'));

  } catch (err) {
    return jsonOut({ error: err.message });
  }
}

/* ───────────────────────── AI PROXY (Groq key tetap di server) ───────────────────────── */
function aiProxy_(data) {
  if (!rateLimit_('ai', 20, 60)) return jsonOut({ error: 'rate_limited' });
  const key = PropertiesService.getScriptProperties().getProperty('GROQ_API_KEY');
  if (!key) return jsonOut({ error: 'GROQ_API_KEY belum diisi' });
  const msgs = data.messages;
  if (!Array.isArray(msgs) || msgs.length < 1 || msgs.length > 10) return jsonOut({ error: 'bad request' });
  let total = 0;
  const clean = [];
  for (const m of msgs) {
    if (!m || ['system','user','assistant'].indexOf(m.role) === -1) return jsonOut({ error: 'bad request' });
    const c = String(m.content || '');
    total += c.length;
    clean.push({ role: m.role, content: c });
  }
  if (total > 15000) return jsonOut({ error: 'terlalu panjang' });
  try {
    const res = UrlFetchApp.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + key },
      payload: JSON.stringify({ model: 'llama-3.1-8b-instant', messages: clean, max_tokens: 300, temperature: 0.7 }),
      muteHttpExceptions: true
    });
    return ContentService.createTextOutput(res.getContentText()).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return jsonOut({ error: 'ai_error' });
  }
}

/* ───────────────────────── PUSH (OneSignal) ───────────────────────── */
function sendPush_(target, title, body, url) {
  const p = PropertiesService.getScriptProperties();
  const appId = p.getProperty('ONESIGNAL_APP_ID'), key = p.getProperty('ONESIGNAL_API_KEY');
  if (!appId || !key) return { ok: false, error: 'ONESIGNAL_APP_ID / ONESIGNAL_API_KEY belum diisi (Project Settings → Script Properties)' };
  const payload = Object.assign({ app_id: appId, target_channel: 'push', headings: { en: title },
    contents: { en: body }, url: url || SITE_URL }, target);
  const call = (prefix) => UrlFetchApp.fetch('https://api.onesignal.com/notifications', {
    method: 'post', contentType: 'application/json; charset=utf-8',
    headers: { Authorization: prefix + ' ' + key }, payload: JSON.stringify(payload), muteHttpExceptions: true });
  try {
    let res = call('Key');
    if (res.getResponseCode() === 401 || res.getResponseCode() === 403) res = call('Basic');
    const code = res.getResponseCode();
    let json = {}; try { json = JSON.parse(res.getContentText()); } catch (_) {}
    const errs = json.errors;
    const hasErr = code >= 300 || (errs && (Array.isArray(errs) ? errs.length > 0 : true));
    return hasErr ? { ok: false, error: 'OneSignal: ' + JSON.stringify(errs || json).slice(0, 300) }
                  : { ok: true, recipients: json.recipients, id: json.id };
  } catch (err) { return { ok: false, error: err.message }; }
}

function sendPushAll_(title, body, url) {
  let r = sendPush_({ included_segments: ['Total Subscriptions'] }, title, body, url);
  if (!r.ok && /segment/i.test(String(r.error))) r = sendPush_({ included_segments: ['Subscribed Users'] }, title, body, url);
  return r;
}

function kirimPengingatMasaAktif() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Orders');
  if (!sheet) return;
  const rows = sheet.getDataRange().getValues();
  if (rows.length < 2) return;
  const H = rows[0].map(h => h.toString().toLowerCase().trim());
  const iResi = H.indexOf('resi'), iNama = H.indexOf('nama'), iHp = H.indexOf('hp'),
        iApp = H.indexOf('app'), iSelesai = H.indexOf('selesai'), iStatus = H.indexOf('status');
  if (iSelesai < 0 || iHp < 0) return;

  const logSheet = getOrCreateSheet_(ss, 'PushLog', ['key','waktu']);
  const sent = {};
  logSheet.getDataRange().getValues().slice(1).forEach(r => { sent[r[0]] = true; });

  const ssTz = ss.getSpreadsheetTimeZone();
  const todayStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const todayMs = Date.parse(todayStr + 'T00:00:00Z');
  const MSG = {
    3: ['⏳ {app} tinggal 3 hari lagi', 'Hai {nama}, langgananmu berakhir {tgl}. Perpanjang sekarang biar nggak putus ya!'],
    1: ['⚠️ {app} berakhir besok', 'Hai {nama}, langgananmu berakhir besok ({tgl}). Yuk perpanjang!'],
    0: ['⛔ {app} berakhir hari ini', 'Hai {nama}, hari ini hari terakhir langgananmu. Perpanjang supaya tetap aktif.']
  };
  const newLogs = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const status = String(iStatus >= 0 ? r[iStatus] : 'aktif').toLowerCase();
    if (/refund|batal|cancel/.test(status)) continue;
    const endStr = toYmd_(r[iSelesai], ssTz);
    if (!endStr) continue;
    const days = Math.round((Date.parse(endStr + 'T00:00:00Z') - todayMs) / 86400000);
    if (!MSG[days]) continue;
    const hp = normalizeHp_(r[iHp]);
    if (!hp) continue;
    const resi = iResi >= 0 ? String(r[iResi]) : '';
    const key = resi + '|' + days + '|' + endStr;
    if (sent[key]) continue;
    const app = String(iApp >= 0 ? r[iApp] : 'Langganan');
    const nama = String(iNama >= 0 ? r[iNama] : 'Kak').split(' ')[0] || 'Kak';
    const fill = s => s.replace('{app}', app).replace('{nama}', nama).replace('{tgl}', endStr);
    const ids = [hp]; if (hp.charAt(0) !== '0') ids.push('0' + hp);
    const res = sendPush_({ include_aliases: { external_id: ids } }, fill(MSG[days][0]), fill(MSG[days][1]),
      SITE_URL + '/?resi=' + encodeURIComponent(resi));
    newLogs.push([key, new Date().toISOString()]);
    sent[key] = true;
    if (!res.ok && /belum diisi/.test(String(res.error))) break;
  }
  if (newLogs.length) logSheet.getRange(logSheet.getLastRow() + 1, 1, newLogs.length, 2).setValues(newLogs);
}

function setupPengingatHarian() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'kirimPengingatMasaAktif') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('kirimPengingatMasaAktif').timeBased().everyDays(1).atHour(9).inTimezone(TZ).create();
}

function tesPush() {
  Logger.log(JSON.stringify(sendPushAll_('🔔 Tes notifikasi Rizanta Store',
    'Kalau ini muncul di HP kamu, push notification sudah jalan!', SITE_URL)));
}

function notifRestock_(ss, produkId, nama) {
  sendPush_({ filters: [
      { field: 'tag', key: tagKey_(produkId), relation: '=', value: '1' },
      { operator: 'OR' },
      { field: 'tag', key: 'info_stok', relation: '=', value: '1' } ] },
    '🎉 ' + nama + ' tersedia lagi!', 'Stok baru masuk. Amankan sebelum habis lagi.', SITE_URL);
  const sh = ss.getSheetByName('Kabari');
  if (!sh) return;
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][1]) === String(produkId) && String(rows[i][5]) === 'menunggu' && !normalizeHp_(rows[i][3])) {
      sh.getRange(i + 1, 6).setValue('dikabari');
    }
  }
}
function tagKey_(id) { return 'restock_' + String(id).replace(/[^a-zA-Z0-9_-]/g, '_'); }

/* ───────────────────────── AUTH & HELPER ───────────────────────── */
function getAdminPass_() {
  const prop = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (prop) return String(prop).trim();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Password'); // fallback lama
  if (!sheet) return '';
  const row = sheet.getDataRange().getValues().find(r => r[0].toString().toLowerCase().trim() === 'password');
  return row ? row[1].toString().trim() : '';
}

function safeEq_(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// Cek password admin + lockout global: 10x salah dalam 15 menit → terkunci 15 menit
function isAdmin_(pass) {
  const p = String(pass || '').trim();
  if (!p) return false;
  const cache = CacheService.getScriptCache();
  if (cache.get('adm_lock')) return false;
  const saved = getAdminPass_();
  const ok = saved !== '' && safeEq_(p, saved);
  if (ok) { cache.remove('adm_fail'); return true; }
  const n = (parseInt(cache.get('adm_fail') || '0') || 0) + 1;
  cache.put('adm_fail', String(n), 900);
  if (n >= 10) cache.put('adm_lock', '1', 900);
  return false;
}
function bukaKunciAdmin() {   // jalankan manual dari editor kalau admin terkunci
  const c = CacheService.getScriptCache(); c.remove('adm_lock'); c.remove('adm_fail');
}

// Pembatas laju sederhana per "ember" waktu (global)
function rateLimit_(name, max, sec) {
  const c = CacheService.getScriptCache();
  const k = 'rl_' + name + '_' + Math.floor(Date.now() / (sec * 1000));
  const n = parseInt(c.get(k) || '0') || 0;
  if (n >= max) return false;
  c.put(k, String(n + 1), sec + 5);
  return true;
}

function normalizeHp_(raw) {
  if (!raw) return '';
  let n = raw.toString().replace(/[\s\-().+\u200B]/g, '');
  if (n.startsWith('62')) n = '0' + n.slice(2);
  return n;
}

function safe_(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function getOrCreateSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function deleteByIdx_(sheet, idx) {
  const i = parseInt(idx);
  if (!isNaN(i) && i >= 0 && i + 2 <= sheet.getLastRow()) sheet.deleteRow(i + 2);
}

function upsertConfig_(sheet, key, value) {
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0] === key) { sheet.getRange(i + 1, 2).setValue(value); return; }
  }
  sheet.appendRow([key, value]);
}

function readSheet_(sheet, display) {
  const rows = display ? sheet.getDataRange().getDisplayValues() : sheet.getDataRange().getValues();
  if (rows.length < 2) return [];
  const headers = rows[0];
  return rows.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => { obj[h.toString().toLowerCase().trim()] = row[i] !== undefined ? row[i] : ''; });
    return obj;
  });
}

// Ambil SATU order berdasarkan resi (nilai tampilan, sama seperti Sheets API)
function getOrder_(ss, resi) {
  const sheet = ss.getSheetByName('Orders');
  if (!sheet) return null;
  const rows = sheet.getDataRange().getDisplayValues();
  if (rows.length < 2) return null;
  const headers = rows[0].map(h => h.toString().toLowerCase().trim());
  let col = headers.indexOf('resi'); if (col < 0) col = 0;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][col]).trim().toUpperCase() === resi) {
      const obj = {};
      headers.forEach((h, j) => { obj[h] = rows[i][j] !== undefined ? rows[i][j] : ''; });
      return obj;
    }
  }
  return null;
}

function toYmd_(v, tz) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v) ? '' : Utilities.formatDate(v, tz || TZ, 'yyyy-MM-dd');
  const s = String(v).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(s);
  return isNaN(d) ? '' : Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

function jsonOut(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

/* ═══════════════════════════════════════════════════════════════
   AKUN MEMBER — daftar & login pakai nomor WhatsApp + password
═══════════════════════════════════════════════════════════════ */

const MEMBER_HEADERS = ['hp', 'nama', 'salt', 'hash', 'dibuat', 'login_terakhir', 'ver'];
const MEMBER_TOKEN_DAYS = 30;
const MEMBER_HASH_ROUNDS = 1500;

/* ───────────── POST: register / login / profile / passwd / link ───────────── */
function memberPost_(data) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (x) { return jsonOut({ status: 'error', message: 'Server sibuk, coba lagi' }); }
  try {
    switch (data.action) {
      case 'register': return memberRegister_(data);
      case 'login':    return memberLogin_(data);
      case 'profile':  return memberProfile_(data);
      case 'passwd':   return memberPasswd_(data);
      case 'link':     return memberLink_(data);                 // ← MAINTENANCE
    }
    return jsonOut({ status: 'error', message: 'Aksi tidak dikenal' });
  } catch (err) {
    return jsonOut({ status: 'error', message: 'Terjadi kesalahan, coba lagi' });
  } finally {
    lock.releaseLock();
  }
}

function memberRegister_(d) {
  if (!rateLimit_('mreg', 10, 60)) return jsonOut({ status: 'error', message: 'Terlalu banyak percobaan, coba lagi sebentar' });
  const hp = normalizeHp_(d.hp);
  const nama = String(d.nama || '').trim().replace(/\s+/g, ' ');
  const pw = String(d.password || '');
  if (!/^08\d{8,12}$/.test(hp)) return jsonOut({ status: 'error', message: 'Nomor WhatsApp tidak valid (contoh: 08123456789)' });
  if (nama.length < 2 || nama.length > 40) return jsonOut({ status: 'error', message: 'Nama harus 2–40 karakter' });
  if (pw.length < 6 || pw.length > 72) return jsonOut({ status: 'error', message: 'Password harus 6–72 karakter' });

  const sheet = memberSheet_();
  if (findMember_(sheet, hp)) return jsonOut({ status: 'error', message: 'Nomor ini sudah terdaftar. Silakan masuk.' });

  const salt = Utilities.getUuid().replace(/-/g, '');
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1).setNumberFormat('@');
  sheet.getRange(row, 1, 1, MEMBER_HEADERS.length).setValues([[
    hp, safe_(nama.slice(0, 40)), salt, hashPw_(pw, salt),
    new Date().toISOString(), new Date().toISOString(), 1
  ]]);
  return jsonOut({ status: 'ok', token: makeToken_(hp, 1), member: { nama: nama, hp: hp, admin: isAdminHp_(hp) } });
}

function memberLogin_(d) {
  if (!rateLimit_('mlogin', 60, 60)) return jsonOut({ status: 'error', message: 'Terlalu banyak percobaan, coba lagi sebentar' });
  const hp = normalizeHp_(d.hp);
  const pw = String(d.password || '');
  const GAGAL = { status: 'error', message: 'Nomor atau password salah' };
  if (!/^08\d{8,12}$/.test(hp) || !pw || pw.length > 72) return jsonOut(GAGAL);

  // Kunci per-nomor: 5x salah → tunggu 15 menit (mencegah tebak password)
  const cache = CacheService.getScriptCache();
  const failKey = 'mf_' + hp;
  const fails = parseInt(cache.get(failKey) || '0') || 0;
  if (fails >= 5) return jsonOut({ status: 'error', message: 'Terlalu banyak salah password. Coba lagi 15 menit lagi.' });

  const sheet = memberSheet_();
  const m = findMember_(sheet, hp);
  const ok = m && safeEq_(hashPw_(pw, String(m.v[2])), String(m.v[3]));
  if (!ok) {
    cache.put(failKey, String(fails + 1), 900);
    return jsonOut(GAGAL);
  }
  cache.remove(failKey);
  sheet.getRange(m.row, 6).setValue(new Date().toISOString());
  return jsonOut({ status: 'ok', token: makeToken_(hp, Number(m.v[6]) || 1), member: { nama: String(m.v[1]), hp: hp, admin: isAdminHp_(hp) } });
}

function memberProfile_(d) {
  const a = authMember_(d.token);
  if (!a) return jsonOut({ status: 'error', message: 'auth' });
  const nama = String(d.nama || '').trim().replace(/\s+/g, ' ');
  if (nama.length < 2 || nama.length > 40) return jsonOut({ status: 'error', message: 'Nama harus 2–40 karakter' });
  a.sheet.getRange(a.row, 2).setValue(safe_(nama));
  return jsonOut({ status: 'ok', member: { nama: nama, hp: a.hp } });
}

function memberPasswd_(d) {
  if (!rateLimit_('mpw', 20, 60)) return jsonOut({ status: 'error', message: 'Terlalu banyak percobaan, coba lagi sebentar' });
  const a = authMember_(d.token);
  if (!a) return jsonOut({ status: 'error', message: 'auth' });
  const oldPw = String(d.old || ''), newPw = String(d.password || '');
  if (newPw.length < 6 || newPw.length > 72) return jsonOut({ status: 'error', message: 'Password baru harus 6–72 karakter' });
  if (!safeEq_(hashPw_(oldPw, String(a.v[2])), String(a.v[3]))) return jsonOut({ status: 'error', message: 'Password lama salah' });
  const salt = Utilities.getUuid().replace(/-/g, '');
  const ver = (Number(a.v[6]) || 1) + 1;           // naikkan versi → semua sesi lama otomatis keluar
  a.sheet.getRange(a.row, 3, 1, 2).setValues([[salt, hashPw_(newPw, salt)]]);
  a.sheet.getRange(a.row, 7).setValue(ver);
  return jsonOut({ status: 'ok', token: makeToken_(a.hp, ver) });
}

/* ───────────── GET: data akun + pesanan milik member (VERSI LAMA, tidak dipakai lagi — diganti memberGet2_ di Maintenance.gs) ───────────── */
function memberGet_(p) {
  if (p.action !== 'me') return jsonOut([]);
  if (!rateLimit_('mme', 120, 60)) return jsonOut({ error: 'rate_limited' });
  const a = authMember_(p.token);
  if (!a) return jsonOut({ error: 'auth' });

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Orders');
  const orders = [];
  if (sh && sh.getLastRow() > 1) {
    const rows = sh.getDataRange().getValues();
    const H = rows[0].map(h => h.toString().toLowerCase().trim());
    const col = n => H.indexOf(n);
    const iHp = col('hp'), iResi = col('resi'), iApp = col('app'), iMulai = col('mulai'),
          iSelesai = col('selesai'), iCat = col('catatan'), iStatus = col('status');
    const tz = ss.getSpreadsheetTimeZone();
    if (iHp >= 0) {
      for (let i = 1; i < rows.length; i++) {
        if (normalizeHp_(rows[i][iHp]) !== a.hp) continue;
        const st = String(iStatus >= 0 ? rows[i][iStatus] : '').toLowerCase();
        orders.push({
          resi: maskResi_(iResi >= 0 ? rows[i][iResi] : ''),
          app: String(iApp >= 0 ? rows[i][iApp] : ''),
          mulai: toYmd_(iMulai >= 0 ? rows[i][iMulai] : '', tz),
          selesai: toYmd_(iSelesai >= 0 ? rows[i][iSelesai] : '', tz),
          catatan: String(iCat >= 0 ? rows[i][iCat] : ''),
          refund: /refund|batal|cancel/.test(st)
        });
      }
    }
  }
  orders.reverse(); // terbaru di atas
  return jsonOut({ member: { nama: a.nama, hp: a.hp, admin: isAdminHp_(a.hp) }, orders: orders });
}

function maskResi_(r) {
  const s = String(r || '').trim();
  if (s.length <= 4) return s ? '••••' : '-';
  return s.slice(0, 2) + '•••' + s.slice(-3);
}

/* ───────────── Helper akun ───────────── */
function memberSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('Members');
  if (!sh) {
    sh = ss.insertSheet('Members');
    sh.appendRow(MEMBER_HEADERS);
    sh.getRange(1, 1, 1, MEMBER_HEADERS.length).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
  }
  return sh;
}

function findMember_(sheet, hp) {
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (normalizeHp_(rows[i][0]) === hp) return { row: i + 1, v: rows[i] };
  }
  return null;
}

// Hash password: SHA-256 berulang + salt unik per akun (password asli tidak pernah disimpan)
function hashPw_(pw, salt) {
  const saltBytes = Utilities.newBlob(salt).getBytes();
  let d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pw, Utilities.Charset.UTF_8);
  for (let i = 0; i < MEMBER_HASH_ROUNDS; i++) {
    d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, d.concat(saltBytes));
  }
  return Utilities.base64Encode(d);
}

function memberSecret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty('MEMBER_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid(); props.setProperty('MEMBER_SECRET', s); }
  return s;
}

function signToken_(p64) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p64, memberSecret_()));
}

function makeToken_(hp, ver) {
  const exp = Date.now() + MEMBER_TOKEN_DAYS * 86400000;
  const p64 = Utilities.base64EncodeWebSafe(hp + '|' + exp + '|' + ver);
  return p64 + '.' + signToken_(p64);
}

// Cek token → kembalikan data member, atau null kalau tidak sah / kedaluwarsa / password sudah diganti
function authMember_(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  if (!safeEq_(signToken_(parts[0]), parts[1])) return null;
  let payload;
  try { payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString().split('|'); }
  catch (e) { return null; }
  if (payload.length !== 3 || Date.now() > Number(payload[1])) return null;
  const sheet = memberSheet_();
  const m = findMember_(sheet, payload[0]);
  if (!m || (Number(m.v[6]) || 1) !== Number(payload[2])) return null;
  return { sheet: sheet, row: m.row, v: m.v, hp: payload[0], nama: String(m.v[1]), ver: Number(payload[2]) };
}

/* ───────────── Admin: reset password member (jalankan manual dari editor) ───────────── */
function resetPasswordMember() {
  const NOMOR = '08xxxxxxxxxx';      // ← isi nomor WA member
  const PASSWORD_BARU = 'ganti-ini'; // ← isi password baru (min. 6 karakter)

  const hp = normalizeHp_(NOMOR);
  const sheet = memberSheet_();
  const m = findMember_(sheet, hp);
  if (!m) { Logger.log('Member tidak ditemukan: ' + hp); return; }
  const salt = Utilities.getUuid().replace(/-/g, '');
  sheet.getRange(m.row, 3, 1, 2).setValues([[salt, hashPw_(PASSWORD_BARU, salt)]]);
  sheet.getRange(m.row, 7).setValue((Number(m.v[6]) || 1) + 1);
  CacheService.getScriptCache().remove('mf_' + hp);
  Logger.log('Password ' + hp + ' sudah direset.');
}

/* ═══════════════════════════════════════════════════════════════
   ADMIN — KELOLA MEMBER (hanya bisa dipanggil dengan password admin)
   Hash & salt TIDAK PERNAH dikirim ke browser.
═══════════════════════════════════════════════════════════════ */

// GET ?sheet=member_admin&action=list
function memberAdminList_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Members');
  if (!sh || sh.getLastRow() < 2) return jsonOut({ members: [], summary: { total: 0, baru7: 0, aktif7: 0, tanpaOrder: 0, terkunci: 0 } });

  // hitung pesanan per nomor HP
  const orderCount = {}, activeCount = {};
  const os = ss.getSheetByName('Orders');
  if (os && os.getLastRow() > 1) {
    const rows = os.getDataRange().getValues();
    const H = rows[0].map(h => h.toString().toLowerCase().trim());
    const iHp = H.indexOf('hp'), iSel = H.indexOf('selesai'), iSt = H.indexOf('status');
    const tz = ss.getSpreadsheetTimeZone();
    const todayStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    if (iHp >= 0) {
      for (let i = 1; i < rows.length; i++) {
        const hp = normalizeHp_(rows[i][iHp]);
        if (!hp) continue;
        orderCount[hp] = (orderCount[hp] || 0) + 1;
        const st = String(iSt >= 0 ? rows[i][iSt] : '').toLowerCase();
        const end = iSel >= 0 ? toYmd_(rows[i][iSel], tz) : '';
        if (!/refund|batal|cancel/.test(st) && end && end >= todayStr) activeCount[hp] = (activeCount[hp] || 0) + 1;
      }
    }
  }

  const cache = CacheService.getScriptCache();
  const rows = sh.getDataRange().getValues();
  const now = Date.now(), D7 = 7 * 86400000;
  const members = [];
  let baru7 = 0, aktif7 = 0, tanpaOrder = 0, terkunci = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const hp = normalizeHp_(r[0]);
    if (!hp) continue;
    const dibuat = r[4] ? String(r[4]) : '', login = r[5] ? String(r[5]) : '';
    const locked = (parseInt(cache.get('mf_' + hp) || '0') || 0) >= 5;
    const oc = orderCount[hp] || 0;
    if (dibuat && now - Date.parse(dibuat) <= D7) baru7++;
    if (login && now - Date.parse(login) <= D7) aktif7++;
    if (!oc) tanpaOrder++;
    if (locked) terkunci++;
    members.push({ hp: hp, admin: isAdminHp_(hp), nama: String(r[1] || ''), dibuat: dibuat, login_terakhir: login,
      pesanan: oc, aktif: activeCount[hp] || 0, terkunci: locked,
      catatan: String(r[7] || ''), vip: String(r[8] || '') === '1' });   // catatan admin & tanda VIP (kolom H, I)
  }
  members.reverse(); // terbaru di atas
  return jsonOut({ members: members, summary: { total: members.length, baru7: baru7, aktif7: aktif7, tanpaOrder: tanpaOrder, terkunci: terkunci } });
}

// POST {sheet:'member_admin', action: reset | rename | unlock | logout | delete | note, hp, ...}
function memberAdminPost_(d) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (x) { return jsonOut({ status: 'error', message: 'Server sibuk, coba lagi' }); }
  try {
    const hp = normalizeHp_(d.hp);
    if (!/^08\d{8,12}$/.test(hp)) return jsonOut({ status: 'error', message: 'Nomor tidak valid' });
    const sheet = memberSheet_();
    const m = findMember_(sheet, hp);
    if (!m) return jsonOut({ status: 'error', message: 'Member tidak ditemukan' });
    const cache = CacheService.getScriptCache();

    switch (d.action) {
      case 'reset': {
        let pw = String(d.password || '');
        let generated = false;
        if (!pw) { pw = randomPw_(8); generated = true; }
        if (pw.length < 6 || pw.length > 72) return jsonOut({ status: 'error', message: 'Password harus 6–72 karakter' });
        const salt = Utilities.getUuid().replace(/-/g, '');
        sheet.getRange(m.row, 3, 1, 2).setValues([[salt, hashPw_(pw, salt)]]);
        sheet.getRange(m.row, 7).setValue((Number(m.v[6]) || 1) + 1);   // sesi lama otomatis keluar
        cache.remove('mf_' + hp);
        return jsonOut({ status: 'ok', password: generated ? pw : undefined });
      }
      case 'rename': {
        const nama = String(d.nama || '').trim().replace(/\s+/g, ' ');
        if (nama.length < 2 || nama.length > 40) return jsonOut({ status: 'error', message: 'Nama harus 2–40 karakter' });
        sheet.getRange(m.row, 2).setValue(safe_(nama));
        return jsonOut({ status: 'ok', nama: nama });
      }
      case 'note': {   // simpan catatan admin + tanda VIP (kolom H & I)
        sheet.getRange(1, 8, 1, 2).setValues([['catatan', 'vip']]);   // header otomatis
        sheet.getRange(m.row, 8, 1, 2).setValues([[
          safe_(String(d.catatan || '').slice(0, 300)),
          d.vip ? '1' : ''
        ]]);
        return jsonOut({ status: 'ok' });
      }
      case 'unlock':
        cache.remove('mf_' + hp);
        return jsonOut({ status: 'ok' });
      case 'logout':
        sheet.getRange(m.row, 7).setValue((Number(m.v[6]) || 1) + 1);
        return jsonOut({ status: 'ok' });
      case 'delete':
        sheet.deleteRow(m.row);
        cache.remove('mf_' + hp);
        return jsonOut({ status: 'ok' });
    }
    return jsonOut({ status: 'error', message: 'Aksi tidak dikenal' });
  } catch (err) {
    return jsonOut({ status: 'error', message: 'Terjadi kesalahan, coba lagi' });
  } finally {
    lock.releaseLock();
  }
}

// Password acak mudah dibaca (tanpa huruf mirip: 0/O, 1/l/I)
function randomPw_(n) {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < n; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

// Nomor WA admin dari Script Properties → ADMIN_HP (pisah koma kalau lebih dari satu).
// Hanya menentukan siapa yang MELIHAT tombol "Panel Admin". Keamanan panel tetap dijaga password admin.
function isAdminHp_(hp) {
  const raw = PropertiesService.getScriptProperties().getProperty('ADMIN_HP');
  if (!raw || !hp) return false;
  const h = normalizeHp_(hp);
  return String(raw).split(',').map(x => normalizeHp_(x.trim())).filter(Boolean).indexOf(h) !== -1;
}
