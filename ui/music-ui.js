(() => {
  'use strict';
  const $ = sel => document.querySelector(sel);

  let musicState = { musicDir: '', tracks: [], playlists: [], counts: { total: 0, ready: 0, active: 0, failed: 0 } };
  let activePlaylistId = 'all';
  let currentTrackId = '';
  let editingTrackId = '';
  let searchKeyword = '';
  let isSeeking = false;
  let lastNonZeroVolume = 1;
  let loopMode = 'list'; // 'list' | 'single' | 'shuffle'
  let biliAuthState = { loggedIn: false, uname: '', mid: '', vipLabel: '' };
  let neteaseAuthState = { configured: false, hasMusicU: false };
  let biliSearchState = { source: 'bilibili', keyword: '', order: 'totalrank', page: 1, numPages: 1, items: [] };
  let biliQrKey = '';
  let biliQrPollTimer = null;
  let playlistDialogMode = { kind: 'create', playlistId: '' };
  let selectedMusicTrackIds = new Set();
  let popoverTrackId = '';
  let pendingDeletePlaylistId = '';
  const VOLUME_STORAGE_KEY = 'lumi_music_volume_v1';
  const LOOP_LABELS = { list: '列表循环', single: '单曲循环', shuffle: '随机播放' };

  function bridge() {
    return window.qianwen || {};
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function platformLabel(platform) {
    if (platform === 'bilibili') return 'B站';
    if (platform === 'netease') return '网易云';
    if (platform === 'xiaoyuzhou') return '小宇宙';
    return '音频';
  }

  function statusInfo(track) {
    if (track.status === 'ready' && track.fileMissing) return { text: '文件缺失', cls: 'failed' };
    if (track.status === 'ready') return { text: '可播放', cls: 'ready' };
    if (track.status === 'resolving') return { text: '解析中…', cls: 'downloading' };
    if (track.status === 'downloading') return { text: `下载中 ${track.progress || 0}%`, cls: 'downloading' };
    if (track.status === 'queued') return { text: '排队下载', cls: 'downloading' };
    if (track.status === 'failed') return { text: '下载失败', cls: 'failed' };
    return { text: track.status || '等待中', cls: '' };
  }

  function getActivePlaylist() {
    if (!activePlaylistId || activePlaylistId === 'all') return null;
    return (musicState.playlists || []).find(p => p.id === activePlaylistId) || null;
  }

  function getScopedTracks() {
    const all = Array.isArray(musicState.tracks) ? musicState.tracks : [];
    const pl = getActivePlaylist();
    if (!pl) return all;
    const byId = new Map(all.map(t => [t.id, t]));
    return (pl.trackIds || []).map(id => byId.get(id)).filter(Boolean);
  }

  function getReadyTracks() {
    return getScopedTracks().filter(t => t.status === 'ready' && !t.fileMissing && t.audioUrl);
  }

  function getCurrentTrack() {
    return (musicState.tracks || []).find(t => t.id === currentTrackId) || null;
  }

  function updatePlayerHeader(track) {
    const bar = $('#musicPlayerBar');
    if (!bar) return;
    if (!track) {
      bar.hidden = true;
      document.body.classList.remove('has-music-player');
      return;
    }
    bar.hidden = false;
    document.body.classList.add('has-music-player');
    const titleEl = $('#musicPlayerTitle');
    const subEl = $('#musicPlayerSub');
    const coverEl = $('#musicPlayerCover');
    if (titleEl) {
      titleEl.textContent = track.title || track.url;
      titleEl.title = track.title || track.url;
    }
    if (subEl) {
      const parts = [track.author || platformLabel(track.platform), track.format || 'FLAC'];
      subEl.textContent = parts.filter(Boolean).join(' · ');
    }
    if (coverEl) {
      if (track.cover && /^https?:\/\//i.test(track.cover)) {
        coverEl.src = track.cover;
        coverEl.hidden = false;
      } else {
        coverEl.hidden = true;
      }
    }
  }

  function syncPlayButton() {
    const audio = $('#musicAudio');
    const btn = $('#musicPlayPauseBtn');
    if (!audio || !btn) return;
    btn.textContent = audio.paused ? '播放' : '暂停';
  }

  function playTrackById(trackId, { toggleIfSame = false } = {}) {
    const audio = $('#musicAudio');
    const track = (musicState.tracks || []).find(t => t.id === trackId);
    if (!audio || !track || track.status !== 'ready' || track.fileMissing || !track.audioUrl) return;

    if (currentTrackId === track.id && audio.src) {
      if (toggleIfSame) {
        if (audio.paused) {
          window.LumiMusicDsp?.attach(audio);
          audio.play().catch(() => {});
        } else {
          audio.pause();
        }
        syncPlayButton();
        renderTrackList();
      }
      return;
    }

    currentTrackId = track.id;
    updatePlayerHeader(track);
    audio.crossOrigin = 'anonymous';
    audio.src = track.audioUrl;
    const speedSel = $('#musicSpeed');
    if (speedSel) audio.playbackRate = Number(speedSel.value) || 1;
    if (window.LumiMusicDsp?.setTrackLoudness) {
      window.LumiMusicDsp.setTrackLoudness(track.replayGainDb);
    } else {
      window.LumiMusicDsp?.resetAutoLevel?.();
    }
    window.LumiMusicDsp?.attach(audio);
    audio.play().catch(err => {
      if (typeof window.addLog === 'function') {
        window.addLog({ type: 'error', message: `播放失败（${track.title}）：${err?.message || err}` });
      }
    });
    syncPlayButton();
    renderTrackList();
  }

  function playStep(delta) {
    const ready = getReadyTracks();
    if (!ready.length) return;
    if (loopMode === 'shuffle' && ready.length > 1) {
      const candidates = ready.filter(t => t.id !== currentTrackId);
      const pick = candidates[Math.floor(Math.random() * candidates.length)] || ready[0];
      playTrackById(pick.id);
      return;
    }
    const idx = ready.findIndex(t => t.id === currentTrackId);
    const nextIdx = idx < 0 ? 0 : (idx + delta + ready.length) % ready.length;
    playTrackById(ready[nextIdx].id);
  }

  function formatPlayCount(num) {
    const n = Number(num) || 0;
    if (n >= 10000) return `${(n / 10000).toFixed(1)}万播放`;
    return n > 0 ? `${n}播放` : '';
  }

  function renderBiliAuth() {
    const badge = $('#biliAuthBadge');
    const loginBtn = $('#biliLoginBtn');
    const logoutBtn = $('#biliLogoutBtn');
    if (badge) {
      badge.classList.toggle('is-logged-in', Boolean(biliAuthState.loggedIn));
      badge.textContent = biliAuthState.loggedIn
        ? `B站已登录：${biliAuthState.uname || '用户'}${biliAuthState.vipLabel ? ` (${biliAuthState.vipLabel})` : ''}`
        : '未登录 B 站';
    }
    if (loginBtn) loginBtn.textContent = biliAuthState.loggedIn ? '切换账号' : '扫码登录 B 站';
    if (logoutBtn) logoutBtn.hidden = !biliAuthState.loggedIn;
    const neBtn = $('#neteaseAuthBtn');
    const neClear = $('#neteaseCookieClear');
    if (neBtn) {
      neBtn.textContent = neteaseAuthState.configured ? '网易云 Cookie ✓' : '网易云 Cookie';
      neBtn.classList.toggle('is-active', Boolean(neteaseAuthState.configured));
    }
    if (neClear) neClear.hidden = !neteaseAuthState.configured;
  }

  function renderBiliSearchResults() {
    const box = $('#musicBiliSearchResults');
    const pager = $('#musicBiliSearchPager');
    const clearBtn = $('#musicBiliSearchClear');
    if (!box) return;
    const items = biliSearchState.items || [];
    if (!items.length) {
      box.hidden = true;
      if (pager) pager.hidden = true;
      if (clearBtn) clearBtn.hidden = true;
      return;
    }
    box.hidden = false;
    if (clearBtn) clearBtn.hidden = false;
    if (pager) pager.hidden = biliSearchState.page >= biliSearchState.numPages;

    const frag = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'music-bili-result-row';

      const main = document.createElement('div');
      main.className = 'music-bili-result-main';
      if (item.cover && /^https?:\/\//i.test(item.cover)) {
        const img = document.createElement('img');
        img.className = 'music-bili-result-cover';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.src = item.cover;
        img.addEventListener('error', () => { img.hidden = true; });
        main.appendChild(img);
      }
      const info = document.createElement('div');
      info.className = 'music-bili-result-info';
      const title = document.createElement('div');
      title.className = 'music-bili-result-title';
      title.textContent = item.title || item.bvid || item.songId;
      title.title = item.title || item.bvid || item.songId;
      const meta = document.createElement('div');
      meta.className = 'music-bili-result-meta';
      const itemKey = item.bvid || item.songId || item.id;
      meta.textContent = item.platform === 'netease'
        ? ['网易云', item.author, item.album ? `《${item.album}》` : '', item.durationText, item.qualityLabel].filter(Boolean).join(' · ')
        : [item.author, item.durationText, formatPlayCount(item.playCount), item.bvid].filter(Boolean).join(' · ');
      info.append(title, meta);
      main.appendChild(info);

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'button primary small music-bili-add';
      addBtn.dataset.itemKey = itemKey;
      addBtn.textContent = '+ 加入歌单';
      row.append(main, addBtn);
      frag.appendChild(row);
    }
    box.replaceChildren(frag);
  }

  function renderPlaylistBar() {
    const tabsEl = $('#musicPlaylistTabs');
    if (!tabsEl) return;

    const playlists = Array.isArray(musicState.playlists) ? musicState.playlists : [];
    if (activePlaylistId !== 'all' && !playlists.some(p => p.id === activePlaylistId)) {
      activePlaylistId = 'all';
    }

    const frag = document.createDocumentFragment();
    const makeItem = ({ id, name, count, isCustom }) => {
      const wrap = document.createElement('div');
      wrap.className = 'music-playlist-item' + (activePlaylistId === id ? ' active' : '');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'music-playlist-tab' + (activePlaylistId === id ? ' active' : '');
      btn.dataset.playlistId = id;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'music-pl-name';
      nameSpan.textContent = name;
      const cntSpan = document.createElement('span');
      cntSpan.className = 'music-pl-count';
      cntSpan.textContent = String(count);
      btn.append(nameSpan, cntSpan);
      wrap.appendChild(btn);

      if (isCustom) {
        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'music-pl-more music-pl-rename';
        renameBtn.dataset.playlistId = id;
        renameBtn.title = '重命名歌单';
        renameBtn.textContent = '✎';
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'music-pl-more music-pl-delete';
        delBtn.dataset.playlistId = id;
        delBtn.title = '删除歌单';
        delBtn.textContent = '×';
        wrap.append(renameBtn, delBtn);
      }
      return wrap;
    };

    frag.appendChild(makeItem({ id: 'all', name: '全部歌曲', count: (musicState.tracks || []).length, isCustom: false }));
    for (const pl of playlists) {
      frag.appendChild(makeItem({ id: pl.id, name: pl.name, count: (pl.trackIds || []).length, isCustom: true }));
    }
    tabsEl.replaceChildren(frag);
  }

  function syncMusicBatchBar(visibleTracks = []) {
    const validIds = new Set((musicState.tracks || []).map(t => t.id));
    for (const id of [...selectedMusicTrackIds]) {
      if (!validIds.has(id)) selectedMusicTrackIds.delete(id);
    }
    const bar = $('#musicBatchBar');
    const countEl = $('#musicSelectedCount');
    const selectAllEl = $('#musicSelectAllTracks');
    const targetSel = $('#musicBatchTargetPlaylist');
    const removeFromPlBtn = $('#musicBatchRemoveFromPlaylist');

    if (bar) bar.hidden = selectedMusicTrackIds.size === 0;
    if (countEl) countEl.textContent = `已选 ${selectedMusicTrackIds.size} 首`;
    if (selectAllEl) {
      selectAllEl.checked = visibleTracks.length > 0 && visibleTracks.every(t => selectedMusicTrackIds.has(t.id));
    }
    if (removeFromPlBtn) {
      removeFromPlBtn.hidden = activePlaylistId === 'all';
    }
    if (targetSel) {
      const playlists = Array.isArray(musicState.playlists) ? musicState.playlists : [];
      targetSel.innerHTML = '<option value="">批量放入歌单…</option>' + playlists.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
    }
  }

  function closePlaylistPopover() {
    popoverTrackId = '';
    const pop = $('#musicPlaylistPopover');
    if (pop) pop.hidden = true;
  }

  function renderPlaylistPopover() {
    const pop = $('#musicPlaylistPopover');
    const listEl = $('#musicPopoverPlaylistList');
    if (!pop || !listEl || !popoverTrackId) return;
    const playlists = Array.isArray(musicState.playlists) ? musicState.playlists : [];
    const frag = document.createDocumentFragment();
    if (!playlists.length) {
      const hint = document.createElement('p');
      hint.className = 'muted';
      hint.style.margin = '2px 4px';
      hint.style.fontSize = '12px';
      hint.textContent = '暂无自定义歌单，请在下方输入创建';
      frag.appendChild(hint);
    } else {
      for (const pl of playlists) {
        const label = document.createElement('label');
        label.className = 'music-popover-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'music-popover-pl-check';
        cb.value = pl.id;
        cb.checked = (pl.trackIds || []).includes(popoverTrackId);
        const span = document.createElement('span');
        span.textContent = pl.name;
        label.append(cb, span);
        frag.appendChild(label);
      }
    }
    listEl.replaceChildren(frag);
  }

  function openPlaylistPopover(trackId, anchorEl) {
    const pop = $('#musicPlaylistPopover');
    if (!pop) return;
    if (!pop.hidden && popoverTrackId === trackId) {
      closePlaylistPopover();
      return;
    }
    popoverTrackId = trackId;
    renderPlaylistPopover();
    pop.hidden = false;
    if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
      const rect = anchorEl.getBoundingClientRect();
      const left = Math.min(window.innerWidth - 246, Math.max(12, rect.right - 230));
      const top = Math.min(window.innerHeight - 280, rect.bottom + 6);
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    }
  }

  function renderTrackList() {
    const listEl = $('#musicTrackList');
    if (!listEl) return;
    renderPlaylistBar();
    const pl = getActivePlaylist();
    const scoped = getScopedTracks();
    const kw = searchKeyword.trim().toLowerCase();
    const filtered = kw
      ? scoped.filter(t => `${t.title || ''} ${t.author || ''} ${t.url || ''}`.toLowerCase().includes(kw))
      : scoped;

    if ($('#musicStageTitle')) {
      $('#musicStageTitle').textContent = pl ? pl.name : '全部歌曲';
    }
    const summaryEl = $('#musicSummary');
    if (summaryEl) {
      if (pl) {
        const readyInPl = scoped.filter(t => t.status === 'ready' && !t.fileMissing).length;
        summaryEl.textContent = `共 ${scoped.length} 首 · 可播放 ${readyInPl} 首`;
      } else {
        const c = musicState.counts || { total: scoped.length, ready: 0, active: 0, failed: 0 };
        summaryEl.textContent = `共 ${c.total} 首 · 可播放 ${c.ready} 首${c.active ? ` · 下载中 ${c.active} 首` : ''}${c.failed ? ` · 失败 ${c.failed} 首` : ''}`;
      }
    }
    const dirEl = $('#musicDirHint');
    if (dirEl && musicState.musicDir) {
      dirEl.textContent = `保存目录：${musicState.musicDir}`;
      dirEl.title = musicState.musicDir;
    }

    syncMusicBatchBar(filtered);

    const frag = document.createDocumentFragment();
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = kw
        ? '没有匹配的曲目。'
        : (pl
          ? `歌单「${pl.name}」还没有歌曲。点击右上角「+ 搜歌 / 链接」添加，或在「全部歌曲」中勾选放入本歌单。`
          : '曲库还是空的。点击右上角「+ 搜歌 / 链接」直接搜索 B 站音乐或粘贴链接。');
      frag.appendChild(empty);
      listEl.replaceChildren(frag);
      return;
    }

    const audio = $('#musicAudio');
    const allPlaylists = Array.isArray(musicState.playlists) ? musicState.playlists : [];
    for (let i = 0; i < filtered.length; i += 1) {
      const track = filtered[i];
      const isCurrent = track.id === currentTrackId;
      const isPlaying = isCurrent && audio && !audio.paused;
      const canPlay = track.status === 'ready' && !track.fileMissing && Boolean(track.audioUrl);
      const isChecked = selectedMusicTrackIds.has(track.id);

      const row = document.createElement('div');
      row.className = 'music-track-row' + (isCurrent ? ' is-playing' : '') + (isChecked ? ' is-checked' : '');
      row.dataset.trackId = track.id;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'music-track-check';
      cb.dataset.trackId = track.id;
      cb.checked = isChecked;
      cb.setAttribute('aria-label', `选择 ${track.title || track.id}`);

      const main = document.createElement('div');
      main.className = 'music-track-main';
      if (canPlay && editingTrackId !== track.id) {
        main.addEventListener('click', e => {
          if (e.target.closest('.music-title-input')) return;
          playTrackById(track.id, { toggleIfSame: true });
        });
      }

      if (track.cover && /^https?:\/\//i.test(track.cover)) {
        const img = document.createElement('img');
        img.className = 'music-track-cover';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.src = track.cover;
        img.addEventListener('error', () => { img.hidden = true; });
        main.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'music-track-cover-placeholder';
        ph.textContent = 'FLAC';
        main.appendChild(ph);
      }

      const info = document.createElement('div');
      info.className = 'music-track-info';
      let titleNode;
      if (editingTrackId === track.id) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'music-title-input';
        input.value = track.title || '';
        input.maxLength = 160;
        input.dataset.trackId = track.id;
        let committed = false;
        const commitRename = async save => {
          if (committed) return;
          committed = true;
          editingTrackId = '';
          const nextTitle = input.value.trim();
          if (save && nextTitle && nextTitle !== track.title && bridge().renameMusicTrack) {
            try {
              const st = await bridge().renameMusicTrack({ trackId: track.id, title: nextTitle });
              if (st) { renderState(st); return; }
            } catch {}
          }
          renderTrackList();
        };
        input.addEventListener('click', ev => ev.stopPropagation());
        input.addEventListener('keydown', ev => {
          if (ev.key === 'Enter') { ev.preventDefault(); commitRename(true); }
          else if (ev.key === 'Escape') { ev.preventDefault(); commitRename(false); }
        });
        input.addEventListener('blur', () => commitRename(true));
        titleNode = input;
        setTimeout(() => { input.focus(); input.select(); }, 0);
      } else {
        const title = document.createElement('span');
        title.className = 'music-track-title';
        title.textContent = (isPlaying ? '▶ ' : '') + (track.title || track.url);
        title.title = `${track.title || track.url}（双击可编辑歌名）`;
        title.addEventListener('dblclick', ev => {
          ev.stopPropagation();
          editingTrackId = track.id;
          renderTrackList();
        });
        titleNode = title;
      }

      const meta = document.createElement('div');
      meta.className = 'music-track-meta';
      const platBadge = document.createElement('span');
      platBadge.className = 'music-badge';
      platBadge.textContent = platformLabel(track.platform);
      const fmtBadge = document.createElement('span');
      fmtBadge.className = 'music-badge flac';
      fmtBadge.textContent = track.format || 'FLAC';
      const st = statusInfo(track);
      const stBadge = document.createElement('span');
      stBadge.className = `music-badge ${st.cls}`;
      stBadge.textContent = st.text;
      meta.append(platBadge, fmtBadge, stBadge);

      const extraParts = [];
      if (track.author) extraParts.push(track.author);
      if (track.collectionTitle && track.collectionTitle !== track.title) extraParts.push(`合集：${track.collectionTitle}`);
      if (track.duration > 0) extraParts.push(formatTime(track.duration));
      if (track.status === 'failed' && track.error) extraParts.push(track.error);
      if (extraParts.length) {
        const extra = document.createElement('span');
        extra.textContent = extraParts.join(' · ');
        meta.appendChild(extra);
      }
      if (!pl) {
        const memberPls = allPlaylists.filter(p => (p.trackIds || []).includes(track.id));
        for (const mp of memberPls.slice(0, 3)) {
          const plTag = document.createElement('span');
          plTag.className = 'music-track-pl-tag';
          plTag.textContent = mp.name;
          meta.appendChild(plTag);
        }
      }

      info.append(titleNode, meta);
      main.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'music-track-actions';

      if (canPlay) {
        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'button primary small music-action-play';
        playBtn.dataset.trackId = track.id;
        playBtn.textContent = isPlaying ? '暂停' : '播放';
        actions.appendChild(playBtn);
      } else if (track.status === 'failed' || track.fileMissing) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'button secondary small music-action-retry';
        retryBtn.dataset.trackId = track.id;
        retryBtn.textContent = '重试';
        actions.appendChild(retryBtn);
      }

      const memberCount = allPlaylists.filter(p => (p.trackIds || []).includes(track.id)).length;
      const plBtn = document.createElement('button');
      plBtn.type = 'button';
      plBtn.className = 'button subtle small music-action-playlists';
      plBtn.dataset.trackId = track.id;
      plBtn.title = '管理所属歌单';
      plBtn.textContent = memberCount > 0 ? `歌单 (${memberCount})` : '+ 歌单';
      actions.appendChild(plBtn);

      const secondary = document.createElement('div');
      secondary.className = 'music-track-secondary';

      if (!kw) {
        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'button subtle small music-action-up';
        upBtn.dataset.trackId = track.id;
        upBtn.title = '上移';
        upBtn.textContent = '↑';
        upBtn.disabled = i === 0;
        const downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'button subtle small music-action-down';
        downBtn.dataset.trackId = track.id;
        downBtn.title = '下移';
        downBtn.textContent = '↓';
        downBtn.disabled = i === filtered.length - 1;
        secondary.append(upBtn, downBtn);
      }

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'button subtle small music-action-rename';
      renameBtn.dataset.trackId = track.id;
      renameBtn.textContent = '重命名';
      secondary.appendChild(renameBtn);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'button subtle small music-action-remove';
      removeBtn.dataset.trackId = track.id;
      removeBtn.textContent = pl ? '移出' : '移除';
      removeBtn.title = pl ? '仅从当前歌单移出' : '从曲库移除';
      secondary.appendChild(removeBtn);

      actions.appendChild(secondary);
      row.append(cb, main, actions);
      frag.appendChild(row);
    }

    listEl.replaceChildren(frag);
  }

  function renderState(state = {}) {
    musicState = {
      musicDir: state.musicDir || musicState.musicDir || '',
      tracks: Array.isArray(state.tracks) ? state.tracks : [],
      playlists: Array.isArray(state.playlists) ? state.playlists : (musicState.playlists || []),
      counts: state.counts || { total: 0, ready: 0, active: 0, failed: 0 }
    };
    const current = getCurrentTrack();
    if (current) updatePlayerHeader(current);
    renderTrackList();
  }

  async function addFromMonitor(video) {
    if (!video?.url || !bridge().addMusicTracks) return;
    const hints = {};
    hints[video.url] = { title: video.title || '', author: video.author || '', cover: video.cover || '', duration: video.duration || 0 };
    if (video.id) hints[video.id] = hints[video.url];
    const playlistId = activePlaylistId !== 'all' ? activePlaylistId : '';
    const res = await bridge().addMusicTracks({ input: video.url, hints, playlistId });
    if (res?.state) renderState(res.state);
    return res;
  }

  function stopBiliQrPoll() {
    if (biliQrPollTimer) {
      clearInterval(biliQrPollTimer);
      biliQrPollTimer = null;
    }
  }

  async function startBiliQrFlow() {
    const dialog = $('#biliLoginDialog');
    const canvas = $('#biliQrCanvas');
    const statusEl = $('#biliQrStatus');
    stopBiliQrPoll();
    if (!bridge().createBiliQr) return;
    if (statusEl) statusEl.textContent = '正在获取二维码…';
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    try {
      const qr = await bridge().createBiliQr();
      biliQrKey = qr.qrcodeKey;
      if (canvas && window.LumiQrMini) {
        window.LumiQrMini.renderToCanvas(canvas, qr.url, { sizePx: 200 });
      }
      if (statusEl) statusEl.textContent = '请使用手机 B 站 App 扫描二维码';
      biliQrPollTimer = setInterval(async () => {
        if (!biliQrKey || !bridge().pollBiliQr) return;
        try {
          const res = await bridge().pollBiliQr({ qrcodeKey: biliQrKey });
          if (statusEl && res?.message) statusEl.textContent = res.message;
          if (res?.status === 'confirmed') {
            stopBiliQrPoll();
            biliAuthState = res.auth || { loggedIn: true };
            renderBiliAuth();
            setTimeout(() => { dialog?.close?.(); }, 700);
          } else if (res?.status === 'expired') {
            stopBiliQrPoll();
          }
        } catch {}
      }, 2000);
    } catch (err) {
      if (statusEl) statusEl.textContent = err?.message || '获取二维码失败，请重试';
    }
  }

  async function runBiliSearch({ append = false } = {}) {
    const sourceSel = $('#musicSearchSource');
    const input = $('#musicBiliSearchInput');
    const orderSel = $('#musicBiliSearchOrder');
    const statusEl = $('#musicBiliSearchStatus');
    const btn = $('#musicBiliSearchBtn');
    const source = sourceSel?.value || biliSearchState.source || 'bilibili';
    const keyword = String(input?.value || biliSearchState.keyword || '').trim();
    if (!keyword) {
      if (statusEl) { statusEl.textContent = '请输入歌名、歌手或关键词。'; statusEl.hidden = false; }
      return;
    }
    const order = orderSel?.value || 'totalrank';
    const nextPage = append ? (biliSearchState.page + 1) : 1;
    if (btn) { btn.disabled = true; btn.textContent = '搜索中…'; }
    if (statusEl) { statusEl.textContent = `正在${source === 'netease' ? '网易云' : 'B 站'}搜索「${keyword}」…`; statusEl.hidden = false; }
    try {
      const res = source === 'netease'
        ? await bridge().searchNeteaseMusic({ keyword, page: nextPage, pageSize: 20 })
        : await bridge().searchBiliMusic({ keyword, page: nextPage, order, pageSize: 20 });
      biliSearchState = {
        source,
        keyword,
        order,
        page: res.page || nextPage,
        numPages: res.numPages || nextPage,
        items: append ? [...biliSearchState.items, ...(res.items || [])] : (res.items || [])
      };
      if (statusEl) {
        if (!biliSearchState.items.length) {
          statusEl.textContent = '未找到匹配曲目，请尝试更换关键词。';
        } else if (source === 'netease') {
          statusEl.textContent = `网易云已找到 ${biliSearchState.items.length} 首（第 ${biliSearchState.page}/${biliSearchState.numPages} 页）`;
        } else {
          statusEl.textContent = `B 站已找到 ${biliSearchState.items.length} 条结果（第 ${biliSearchState.page}/${biliSearchState.numPages} 页）${res.loggedIn ? '' : ' · 登录 B 站可获得更全结果'}`;
        }
        statusEl.hidden = false;
      }
      renderBiliSearchResults();
    } catch (err) {
      if (statusEl) { statusEl.textContent = err?.message || '搜索失败'; statusEl.hidden = false; }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '搜索'; }
    }
  }

  function openPlaylistDialog(kind, playlistId = '') {
    playlistDialogMode = { kind, playlistId };
    const dialog = $('#musicPlaylistDialog');
    const titleEl = $('#musicPlaylistDialogTitle');
    const input = $('#musicPlaylistNameInput');
    const errEl = $('#musicPlaylistDialogError');
    if (!dialog || !input) return;
    const pl = kind === 'rename' ? (musicState.playlists || []).find(p => p.id === playlistId) : null;
    if (titleEl) titleEl.textContent = kind === 'rename' ? '重命名歌单' : '新建歌单';
    input.value = pl ? pl.name : '';
    if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
    if (typeof dialog.showModal === 'function') dialog.showModal();
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }

  function bindEvents() {
    if (bridge().getBiliAuthStatus) {
      bridge().getBiliAuthStatus().then(st => {
        if (st) { biliAuthState = st; renderBiliAuth(); }
      }).catch(() => {});
    }
    if (bridge().getNeteaseAuthStatus) {
      bridge().getNeteaseAuthStatus().then(st => {
        if (st) { neteaseAuthState = st; renderBiliAuth(); }
      }).catch(() => {});
    }

    $('#neteaseAuthBtn')?.addEventListener('click', () => {
      const dialog = $('#neteaseCookieDialog');
      const errEl = $('#neteaseCookieError');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
    });
    $('#neteaseCookieCancel')?.addEventListener('click', () => $('#neteaseCookieDialog')?.close?.());
    $('#neteaseCookieSave')?.addEventListener('click', async () => {
      const input = $('#neteaseCookieInput');
      const errEl = $('#neteaseCookieError');
      const cookie = String(input?.value || '').trim();
      if (!cookie) {
        if (errEl) { errEl.textContent = '请输入 MUSIC_U 或 Cookie 字符串。'; errEl.hidden = false; }
        return;
      }
      try {
        if (bridge().setNeteaseCookie) {
          const st = await bridge().setNeteaseCookie({ cookie });
          if (st) { neteaseAuthState = st; renderBiliAuth(); }
        }
        if (input) input.value = '';
        $('#neteaseCookieDialog')?.close?.();
      } catch (err) {
        if (errEl) { errEl.textContent = err?.message || '保存失败'; errEl.hidden = false; }
      }
    });
    $('#neteaseCookieClear')?.addEventListener('click', async () => {
      if (!bridge().logoutNetease) return;
      const st = await bridge().logoutNetease();
      if (st) { neteaseAuthState = st; renderBiliAuth(); }
      $('#neteaseCookieDialog')?.close?.();
    });

    $('#musicSearchSource')?.addEventListener('change', () => {
      const source = $('#musicSearchSource')?.value || 'bilibili';
      const orderSel = $('#musicBiliSearchOrder');
      if (orderSel) orderSel.hidden = source === 'netease';
      if (String($('#musicBiliSearchInput')?.value || '').trim()) {
        runBiliSearch({ append: false });
      }
    });

    $('#biliLoginBtn')?.addEventListener('click', () => startBiliQrFlow());
    $('#biliQrRefresh')?.addEventListener('click', () => startBiliQrFlow());
    $('#biliLoginClose')?.addEventListener('click', () => {
      stopBiliQrPoll();
      $('#biliLoginDialog')?.close?.();
    });
    $('#biliLoginDialog')?.addEventListener('close', stopBiliQrPoll);
    $('#biliLogoutBtn')?.addEventListener('click', async () => {
      if (!bridge().logoutBili) return;
      const st = await bridge().logoutBili();
      if (st) { biliAuthState = st; renderBiliAuth(); }
    });

    $('#musicBiliSearchBtn')?.addEventListener('click', () => runBiliSearch({ append: false }));
    $('#musicBiliSearchMore')?.addEventListener('click', () => runBiliSearch({ append: true }));
    $('#musicBiliSearchInput')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); runBiliSearch({ append: false }); }
    });
    $('#musicBiliSearchClear')?.addEventListener('click', () => {
      biliSearchState = { source: $('#musicSearchSource')?.value || 'bilibili', keyword: '', order: 'totalrank', page: 1, numPages: 1, items: [] };
      const statusEl = $('#musicBiliSearchStatus');
      if (statusEl) statusEl.hidden = true;
      renderBiliSearchResults();
    });

    $('#musicBiliSearchResults')?.addEventListener('click', async e => {
      const btn = e.target.closest('.music-bili-add');
      if (!btn || btn.disabled) return;
      const key = btn.dataset.itemKey || btn.dataset.bvid;
      const item = (biliSearchState.items || []).find(x => (x.bvid || x.songId || x.id) === key);
      if (!item || !bridge().addMusicTracks) return;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = '加入中…';
      try {
        const hintObj = { title: item.title, author: item.author, cover: item.cover, duration: item.duration };
        const hints = { [item.url]: hintObj };
        if (item.bvid) hints[item.bvid] = hintObj;
        if (item.songId) hints[item.songId] = hintObj;
        const playlistId = activePlaylistId !== 'all' ? activePlaylistId : '';
        const res = await bridge().addMusicTracks({ input: item.url, hints, playlistId });
        if (res?.state) renderState(res.state);
        btn.textContent = res?.addedCount > 1 ? `已加入 ${res.addedCount} 首` : '已加入';
      } catch (err) {
        btn.disabled = false;
        btn.textContent = orig;
        const statusEl = $('#musicBiliSearchStatus');
        if (statusEl) { statusEl.textContent = err?.message || '加入歌单失败'; statusEl.hidden = false; }
      }
    });

    $('#toggleMusicAddDrawer')?.addEventListener('click', () => {
      const drawer = $('#musicAddDrawer');
      const btn = $('#toggleMusicAddDrawer');
      if (!drawer) return;
      drawer.hidden = !drawer.hidden;
      btn?.classList.toggle('active', !drawer.hidden);
      btn?.setAttribute('aria-expanded', String(!drawer.hidden));
      if (!drawer.hidden) $('#musicBiliSearchInput')?.focus();
    });
    $('#closeMusicAddDrawer')?.addEventListener('click', () => {
      const drawer = $('#musicAddDrawer');
      const btn = $('#toggleMusicAddDrawer');
      if (drawer) drawer.hidden = true;
      btn?.classList.remove('active');
      btn?.setAttribute('aria-expanded', 'false');
    });
    document.querySelectorAll('.music-drawer-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.addTab;
        document.querySelectorAll('.music-drawer-tab').forEach(t => t.classList.toggle('active', t === tab));
        if ($('#musicBiliSearchCard')) $('#musicBiliSearchCard').hidden = target !== 'search';
        if ($('#musicLinkBox')) $('#musicLinkBox').hidden = target !== 'links';
      });
    });

    $('#toggleMusicWorkbench')?.addEventListener('click', () => {
      const card = $('#musicFoobarCard');
      if (card && card.hidden) window.LumiMusicDsp?.openWorkbench();
      else $('#closeMusicWorkbench')?.click();
    });
    $('#closeMusicWorkbench')?.addEventListener('click', () => {
      const card = $('#musicFoobarCard');
      const btn = $('#toggleMusicWorkbench');
      if (card) card.hidden = true;
      btn?.classList.remove('active');
      btn?.setAttribute('aria-expanded', 'false');
      window.LumiMusicDsp?.syncVisualizerLoop();
    });

    $('#musicPlaylistTabs')?.addEventListener('click', e => {
      const renameBtn = e.target.closest('.music-pl-rename');
      if (renameBtn) {
        e.stopPropagation();
        openPlaylistDialog('rename', renameBtn.dataset.playlistId);
        return;
      }
      const delBtn = e.target.closest('.music-pl-delete');
      if (delBtn) {
        e.stopPropagation();
        const plId = delBtn.dataset.playlistId;
        const pl = (musicState.playlists || []).find(p => p.id === plId);
        const dialog = $('#musicPlaylistDeleteDialog');
        if (dialog && typeof dialog.showModal === 'function') {
          pendingDeletePlaylistId = plId;
          if ($('#musicPlaylistDeleteSubject')) $('#musicPlaylistDeleteSubject').textContent = pl ? `歌单「${pl.name}」（含 ${pl.trackIds.length} 首曲目）` : plId;
          dialog.showModal();
        }
        return;
      }
      const tab = e.target.closest('.music-playlist-tab');
      if (!tab) return;
      activePlaylistId = tab.dataset.playlistId || 'all';
      selectedMusicTrackIds.clear();
      closePlaylistPopover();
      renderTrackList();
    });
    $('#musicPlaylistDeleteCancel')?.addEventListener('click', () => {
      pendingDeletePlaylistId = '';
      $('#musicPlaylistDeleteDialog')?.close?.();
    });
    $('#musicPlaylistDeleteConfirm')?.addEventListener('click', async () => {
      const plId = pendingDeletePlaylistId;
      pendingDeletePlaylistId = '';
      $('#musicPlaylistDeleteDialog')?.close?.();
      if (!plId || !bridge().deleteMusicPlaylist) return;
      const st = await bridge().deleteMusicPlaylist({ playlistId: plId });
      if (activePlaylistId === plId) activePlaylistId = 'all';
      if (st) renderState(st);
    });
    $('#createMusicPlaylistBtn')?.addEventListener('click', () => openPlaylistDialog('create'));
    $('#musicPlaylistDialogCancel')?.addEventListener('click', () => $('#musicPlaylistDialog')?.close?.());
    $('#musicPlaylistDialogConfirm')?.addEventListener('click', async () => {
      const input = $('#musicPlaylistNameInput');
      const errEl = $('#musicPlaylistDialogError');
      const name = String(input?.value || '').trim();
      if (!name) {
        if (errEl) { errEl.textContent = '请输入歌单名称。'; errEl.hidden = false; }
        return;
      }
      try {
        if (playlistDialogMode.kind === 'rename' && bridge().renameMusicPlaylist) {
          const st = await bridge().renameMusicPlaylist({ playlistId: playlistDialogMode.playlistId, name });
          if (st) renderState(st);
        } else if (bridge().createMusicPlaylist) {
          const res = await bridge().createMusicPlaylist({ name });
          if (res?.playlist?.id) activePlaylistId = res.playlist.id;
          if (res?.state) renderState(res.state);
        }
        $('#musicPlaylistDialog')?.close?.();
      } catch (err) {
        if (errEl) { errEl.textContent = err?.message || '操作失败'; errEl.hidden = false; }
      }
    });
    $('#musicPlaylistNameInput')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); $('#musicPlaylistDialogConfirm')?.click(); }
    });

    $('#addMusicLinks')?.addEventListener('click', async () => {
      const inputEl = $('#musicLinkInput');
      const statusEl = $('#musicAddStatus');
      const raw = String(inputEl?.value || '').trim();
      if (!raw) {
        if (statusEl) { statusEl.textContent = '请先粘贴 B 站或小宇宙链接。'; statusEl.hidden = false; }
        return;
      }
      try {
        const playlistId = activePlaylistId !== 'all' ? activePlaylistId : '';
        const res = await bridge().addMusicTracks({ input: raw, playlistId });
        if (res?.state) renderState(res.state);
        if (inputEl) inputEl.value = '';
        if (statusEl) {
          statusEl.textContent = `已加入 ${res?.addedCount || 0} 首无损下载队列${res?.skippedCount ? `（跳过 ${res.skippedCount} 首重复曲目）` : ''}。`;
          statusEl.hidden = false;
        }
      } catch (err) {
        if (statusEl) { statusEl.textContent = err?.message || '加入歌单失败'; statusEl.hidden = false; }
      }
    });

    $('#openMusicDir')?.addEventListener('click', () => {
      if (musicState.musicDir && bridge().openOutput) {
        bridge().openOutput(musicState.musicDir);
      }
    });

    $('#musicSearch')?.addEventListener('input', e => {
      searchKeyword = String(e.target.value || '');
      renderTrackList();
    });

    $('#musicTrackList')?.addEventListener('click', async e => {
      const playBtn = e.target.closest('.music-action-play');
      if (playBtn) {
        e.stopPropagation();
        playTrackById(playBtn.dataset.trackId, { toggleIfSame: true });
        return;
      }
      const retryBtn = e.target.closest('.music-action-retry');
      if (retryBtn) {
        e.stopPropagation();
        const st = await bridge().retryMusicTrack({ trackId: retryBtn.dataset.trackId });
        if (st) renderState(st);
        return;
      }
      const upBtn = e.target.closest('.music-action-up');
      if (upBtn) {
        e.stopPropagation();
        const st = await bridge().reorderMusicTrack({ trackId: upBtn.dataset.trackId, direction: 'up', playlistId: activePlaylistId });
        if (st) renderState(st);
        return;
      }
      const downBtn = e.target.closest('.music-action-down');
      if (downBtn) {
        e.stopPropagation();
        const st = await bridge().reorderMusicTrack({ trackId: downBtn.dataset.trackId, direction: 'down', playlistId: activePlaylistId });
        if (st) renderState(st);
        return;
      }
      const plBtn = e.target.closest('.music-action-playlists');
      if (plBtn) {
        e.stopPropagation();
        openPlaylistPopover(plBtn.dataset.trackId, plBtn);
        return;
      }
      const renameBtn = e.target.closest('.music-action-rename');
      if (renameBtn) {
        e.stopPropagation();
        editingTrackId = renameBtn.dataset.trackId;
        renderTrackList();
        return;
      }
      const removeBtn = e.target.closest('.music-action-remove');
      if (removeBtn) {
        e.stopPropagation();
        const trackId = removeBtn.dataset.trackId;
        selectedMusicTrackIds.delete(trackId);
        if (activePlaylistId !== 'all' && bridge().removeTrackFromPlaylist) {
          const st = await bridge().removeTrackFromPlaylist({ playlistId: activePlaylistId, trackId });
          if (st) renderState(st);
          return;
        }
        const deleteFile = Boolean($('#musicDeleteFileToggle')?.checked);
        const audio = $('#musicAudio');
        if (trackId === currentTrackId && audio) {
          audio.pause();
          audio.removeAttribute('src');
          currentTrackId = '';
          updatePlayerHeader(null);
        }
        const st = await bridge().removeMusicTrack({ trackId, deleteFile });
        if (st) renderState(st);
      }
    });

    $('#musicTrackList')?.addEventListener('change', e => {
      const cb = e.target.closest('.music-track-check');
      if (!cb) return;
      if (cb.checked) selectedMusicTrackIds.add(cb.dataset.trackId);
      else selectedMusicTrackIds.delete(cb.dataset.trackId);
      cb.closest('.music-track-row')?.classList.toggle('is-checked', cb.checked);
      syncMusicBatchBar(getScopedTracks());
    });

    $('#musicSelectAllTracks')?.addEventListener('change', e => {
      const checked = Boolean(e.target.checked);
      document.querySelectorAll('#musicTrackList .music-track-check').forEach(cb => {
        cb.checked = checked;
        if (checked) selectedMusicTrackIds.add(cb.dataset.trackId);
        else selectedMusicTrackIds.delete(cb.dataset.trackId);
        cb.closest('.music-track-row')?.classList.toggle('is-checked', checked);
      });
      syncMusicBatchBar(getScopedTracks());
    });

    $('#musicClearSelection')?.addEventListener('click', () => {
      selectedMusicTrackIds.clear();
      renderTrackList();
    });

    $('#musicBatchTargetPlaylist')?.addEventListener('change', async e => {
      const playlistId = e.target.value;
      e.target.value = '';
      if (!playlistId || !selectedMusicTrackIds.size || !bridge().batchAddTracksToPlaylist) return;
      const st = await bridge().batchAddTracksToPlaylist({ playlistId, trackIds: [...selectedMusicTrackIds] });
      if (st) renderState(st);
    });

    $('#musicBatchRemoveFromPlaylist')?.addEventListener('click', async () => {
      if (activePlaylistId === 'all' || !selectedMusicTrackIds.size || !bridge().batchRemoveTracksFromPlaylist) return;
      const trackIds = [...selectedMusicTrackIds];
      selectedMusicTrackIds.clear();
      const st = await bridge().batchRemoveTracksFromPlaylist({ playlistId: activePlaylistId, trackIds });
      if (st) renderState(st);
    });

    $('#musicBatchDeleteTracks')?.addEventListener('click', async () => {
      if (!selectedMusicTrackIds.size || !bridge().batchRemoveMusicTracks) return;
      const trackIds = [...selectedMusicTrackIds];
      const deleteFile = Boolean($('#musicDeleteFileToggle')?.checked);
      if (trackIds.includes(currentTrackId)) {
        const audio = $('#musicAudio');
        if (audio) { audio.pause(); audio.removeAttribute('src'); }
        currentTrackId = '';
        updatePlayerHeader(null);
      }
      selectedMusicTrackIds.clear();
      const st = await bridge().batchRemoveMusicTracks({ trackIds, deleteFile });
      if (st) renderState(st);
    });

    $('#musicPopoverPlaylistList')?.addEventListener('change', async e => {
      const cb = e.target.closest('.music-popover-pl-check');
      if (!cb || !popoverTrackId || !bridge().setTrackPlaylists) return;
      const wanted = [...document.querySelectorAll('#musicPopoverPlaylistList .music-popover-pl-check:checked')].map(el => el.value);
      const st = await bridge().setTrackPlaylists({ trackId: popoverTrackId, playlistIds: wanted });
      if (st) {
        renderState(st);
        renderPlaylistPopover();
      }
    });

    $('#musicPopoverCreateBtn')?.addEventListener('click', async () => {
      const input = $('#musicPopoverNewName');
      const name = String(input?.value || '').trim();
      if (!name || !popoverTrackId || !bridge().createMusicPlaylist) return;
      try {
        const res = await bridge().createMusicPlaylist({ name });
        if (input) input.value = '';
        if (res?.playlist?.id && bridge().addTrackToPlaylist) {
          const st = await bridge().addTrackToPlaylist({ playlistId: res.playlist.id, trackId: popoverTrackId });
          if (st) renderState(st);
        } else if (res?.state) {
          renderState(res.state);
        }
        renderPlaylistPopover();
      } catch {}
    });

    document.addEventListener('click', e => {
      const pop = $('#musicPlaylistPopover');
      if (pop && !pop.hidden && !pop.contains(e.target) && !e.target.closest('.music-action-playlists')) {
        closePlaylistPopover();
      }
    });

    const audio = $('#musicAudio');
    const seek = $('#musicSeek');
    const curTimeEl = $('#musicCurrentTime');
    const totalTimeEl = $('#musicTotalTime');

    if (audio) {
      audio.addEventListener('loadedmetadata', () => {
        if (seek && Number.isFinite(audio.duration)) seek.max = String(audio.duration);
        if (totalTimeEl) totalTimeEl.textContent = formatTime(audio.duration);
      });
      audio.addEventListener('timeupdate', () => {
        if (isSeeking) return;
        if (seek && Number.isFinite(audio.currentTime)) seek.value = String(audio.currentTime);
        if (curTimeEl) curTimeEl.textContent = formatTime(audio.currentTime);
      });
      audio.addEventListener('play', () => { syncPlayButton(); renderTrackList(); });
      audio.addEventListener('pause', () => { syncPlayButton(); renderTrackList(); });
      audio.addEventListener('ended', () => {
        if (loopMode === 'single') {
          audio.currentTime = 0;
          audio.play().catch(() => {});
        } else {
          playStep(1);
        }
      });
    }

    if (seek && audio) {
      seek.addEventListener('input', () => {
        isSeeking = true;
        if (curTimeEl) curTimeEl.textContent = formatTime(seek.value);
      });
      seek.addEventListener('change', () => {
        audio.currentTime = Number(seek.value) || 0;
        isSeeking = false;
      });
    }

    $('#musicPlayPauseBtn')?.addEventListener('click', () => {
      if (!audio) return;
      if (!currentTrackId) {
        const first = getReadyTracks()[0];
        if (first) playTrackById(first.id);
        return;
      }
      if (audio.paused) {
        window.LumiMusicDsp?.attach(audio);
        audio.play().catch(() => {});
      } else {
        audio.pause();
      }
      syncPlayButton();
      window.LumiMusicDsp?.syncVisualizerLoop();
    });

    audio?.addEventListener('play', () => window.LumiMusicDsp?.syncVisualizerLoop());
    audio?.addEventListener('pause', () => window.LumiMusicDsp?.syncVisualizerLoop());
    audio?.addEventListener('ended', () => window.LumiMusicDsp?.syncVisualizerLoop());

    $('#musicDspShortcut')?.addEventListener('click', () => {
      document.querySelector('.nav[data-target="music"]')?.click();
      window.LumiMusicDsp?.openWorkbench();
    });

    $('#musicPrevBtn')?.addEventListener('click', () => playStep(-1));
    $('#musicNextBtn')?.addEventListener('click', () => playStep(1));

    $('#musicLoopBtn')?.addEventListener('click', () => {
      const order = ['list', 'single', 'shuffle'];
      loopMode = order[(order.indexOf(loopMode) + 1) % order.length];
      const btn = $('#musicLoopBtn');
      if (btn) btn.textContent = LOOP_LABELS[loopMode];
    });

    $('#musicSpeed')?.addEventListener('change', e => {
      if (audio) audio.playbackRate = Number(e.target.value) || 1;
    });

    const volumeSlider = $('#musicVolume');
    const volumeText = $('#musicVolumeText');
    const muteBtn = $('#musicMuteBtn');

    function applyVolume(rawVal, { save = true } = {}) {
      if (!audio) return;
      const v = Math.min(1, Math.max(0, Number.isFinite(Number(rawVal)) ? Number(rawVal) : 1));
      audio.volume = v;
      audio.muted = v === 0;
      if (v > 0) lastNonZeroVolume = v;
      if (volumeSlider) volumeSlider.value = String(v);
      if (volumeText) volumeText.textContent = `${Math.round(v * 100)}%`;
      if (muteBtn) muteBtn.textContent = audio.muted ? '取消静音' : '静音';
      if (save) {
        try { localStorage.setItem(VOLUME_STORAGE_KEY, String(v)); } catch {}
      }
    }

    if (audio) {
      let savedVol = 1;
      try {
        const rawStored = localStorage.getItem(VOLUME_STORAGE_KEY);
        if (rawStored !== null && rawStored !== '') {
          const stored = Number(rawStored);
          // Never enter Music Mode muted: restore non-zero volume or default to 100%
          if (Number.isFinite(stored) && stored > 0 && stored <= 1) savedVol = stored;
        }
      } catch {}
      lastNonZeroVolume = savedVol;
      applyVolume(savedVol, { save: false });
    }

    volumeSlider?.addEventListener('input', e => {
      applyVolume(e.target.value);
    });
    volumeSlider?.addEventListener('change', e => {
      applyVolume(e.target.value);
    });
    volumeSlider?.addEventListener('wheel', e => {
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      const base = audio?.muted ? 0 : (audio?.volume ?? 1);
      applyVolume(Math.round((base + step) * 100) / 100);
    }, { passive: false });

    muteBtn?.addEventListener('click', () => {
      if (!audio) return;
      if (audio.muted || audio.volume === 0) {
        applyVolume(lastNonZeroVolume > 0 ? lastNonZeroVolume : 0.8);
      } else {
        lastNonZeroVolume = audio.volume;
        applyVolume(0);
      }
    });

    $('#musicClosePlayer')?.addEventListener('click', () => {
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
      }
      currentTrackId = '';
      updatePlayerHeader(null);
      renderTrackList();
    });
  }

  window.LumiMusicUI = { renderState, addFromMonitor, playTrackById };
  window.addEventListener('DOMContentLoaded', bindEvents);
})();
