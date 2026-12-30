// Playback starts only from an explicit user gesture; native controls
// remain usable without JS.
//
// Loading state (Dec 29, 2026): pressing play on a slow connection used
// to leave a frozen poster with a disabled button and no sign anything
// was happening. The player now shows a corner spinner (CSS,
// [data-loading="true"]), marks the button aria-busy, and announces
// "Loading video…" in the existing status line until playback actually
// starts, stalls, pauses, ends or fails.
for (const section of document.querySelectorAll('[data-product-film]')) {
  const video = section.querySelector('video');
  const button = section.querySelector('[data-film-play]');
  const status = section.querySelector('[data-film-status]');
  const fallback = section.querySelector('.film-fallback');
  if (!video || !button || !status) continue;
  const player = section.querySelector('.film-player');
  button.hidden = false;

  function setLoading(loading) {
    if (player && player.dataset) {
      if (loading) player.dataset.loading = 'true';
      else delete player.dataset.loading;
    }
    if (typeof button.setAttribute === 'function') {
      if (loading) button.setAttribute('aria-busy', 'true');
      else if (typeof button.removeAttribute === 'function') button.removeAttribute('aria-busy');
    }
    if (loading) status.textContent = 'Loading video…';
    else if (status.textContent === 'Loading video…') status.textContent = '';
  }

  async function play() {
    if (button.disabled) return;
    status.textContent = '';
    button.disabled = true;
    setLoading(true);
    let timer;
    try {
      await Promise.race([
        video.play(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('media_timeout')), 8000); }),
      ]);
    } catch {
      video.pause();
      setLoading(false);
      status.textContent = 'The video could not play. Use the transcript or interactive demo below.';
      button.hidden = true;
    } finally {
      clearTimeout(timer);
      button.disabled = false;
      if (video.paused) setLoading(false);
    }
  }
  button.addEventListener('click', play);
  for (const link of document.querySelectorAll('a[data-film-trigger]')) link.addEventListener('click', play);
  video.addEventListener('waiting', () => setLoading(true));
  video.addEventListener('playing', () => {
    setLoading(false);
    if (document.activeElement === button) video.focus();
    button.hidden = true;
  });
  video.addEventListener('pause', () => {
    setLoading(false);
    button.hidden = false;
    button.setAttribute('aria-label', video.ended ? 'Replay 30-second overview' : 'Resume product overview');
  });
  video.addEventListener('ended', () => {
    setLoading(false);
    button.hidden = false;
    button.setAttribute('aria-label', 'Replay 30-second overview');
  });
  function unavailable() {
    setLoading(false);
    button.hidden = true;
    if (fallback) fallback.hidden = false;
    status.textContent = 'The video is unavailable. The transcript and interactive demo are still available.';
  }
  video.addEventListener('error', unavailable);
  for (const source of video.querySelectorAll('source')) source.addEventListener('error', unavailable);
}
