<script lang="ts">
  import { onMount } from 'svelte';
  let { data, form } = $props();
  type Track = { id: string; title: string; status: string; labels: string[]; source: string; version: number; url: string; due: string | null };
  type Job = { id: string; track_id: string; state: string; worker?: string; error?: string; plan: { stage?: string; instruments: string[]; steps: unknown[] } };
  type Payment = { id: string; track_id: string; kind: string; currency: string; minor: number; note: string };
  type Day = { date: string; study: string; work: string; revisions?: {id: string; title: string; note: string; url: string}[]; tracks: { title: string; url: string }[] };
  let tracks = $state<Track[]>([]), jobs = $state<Job[]>([]), payments = $state<Payment[]>([]);
  let message = $state(''), busy = $state(false), selected = $state(''), source = $state(''), labels = $state('');
  let amount = $state(''), currency = $state('EUR'), kind = $state('earned'), note = $state('');
  let start = $state('2026-12-01'), end = $state('2026-12-31'), days = $state<Day[]>([]);
  const title = (id: string) => tracks.find(t => t.id === id)?.title ?? id;
  async function api(route: string, args?: unknown) {
    const r = await fetch('/nonstop/api' + route, { method: args === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: args === undefined ? undefined : JSON.stringify(args) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error ?? 'Сервер недоступен'); return d;
  }
  async function run(fn: () => Promise<void>) { if (busy) return; busy = true; try { await fn(); } catch (e) { message = e instanceof Error ? e.message : 'Не удалось выполнить действие'; } finally { busy = false; } }
  function choose(id: string) { selected = id; const t = tracks.find(t => t.id === id); source = t?.source ?? ''; labels = t?.labels.join(', ') ?? ''; }
  async function refresh() { const s = await api('/snapshot'); tracks = s.tracks; jobs = s.jobs; payments = s.payments; if (!selected && tracks.length) choose(tracks[0].id); }
  async function save(stage?: 'download' | 'separate') { const t = tracks.find(t => t.id === selected); if (!t) throw new Error('Выбери песню'); await api('/track', { trackId: selected, version: t.version, source, labels: labels.split(',').map(x => x.trim()).filter(Boolean) }); try { if (stage) await api('/queue', { trackId: selected, stage }); } finally { await refresh(); } message = stage ? 'Задача добавлена: ' + (stage === 'download' ? 'скачивание' : 'разделение') + '. Её выполнит подключённое приложение.' : 'Настройки задачи сохранены'; }
  async function payment() {
    const raw = amount.trim().replace(',', '.'); if (!/^-?\d{1,7}(\.\d{1,2})?$/.test(raw)) throw new Error('Проверь сумму');
    const [whole, fraction = ''] = raw.replace('-', '').split('.'); const minor = (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * (raw.startsWith('-') ? -1 : 1);
    await api('/payment', { trackId: selected, kind, minor, currency: currency.toUpperCase(), note, externalKey: crypto.randomUUID() }); amount = ''; note = ''; await refresh(); message = 'Запись добавлена в журнал';
  }
  async function batch(stage: 'download' | 'separate') { let count = 0, skipped = 0; for (const t of tracks.filter(t => t.status === (stage === 'download' ? 'В очереди' : 'Скачены'))) { try { await api('/queue', { trackId: t.id, stage }); count++; } catch { skipped++; } } await refresh(); message = `Добавлено: ${count}. Пропущено (проверь ссылки, метки, активные задачи): ${skipped}`; }
  let totals = $derived.by(() => { const out: Record<string, number> = {}; for (const p of payments) out[p.currency] = (out[p.currency] ?? 0) + p.minor * (p.kind === 'paid' ? -1 : 1); return out; });
  onMount(() => { if (data.authenticated) run(refresh); });
</script>

<svelte:head><title>Nonstop2k · private</title><meta name="robots" content="noindex,nofollow"/><meta name="referrer" content="no-referrer"/></svelte:head>
<div class="n2k">
  <div class="heading"><div><small>PRIVATE WORKSPACE</small><h1>Nonstop2k</h1></div>{#if data.authenticated}<form method="POST" action="?/logout"><button>Выйти</button></form>{/if}</div>
  {#if !data.configured}
    <p>Раздел подготовлен. Для запуска нужно подключить Postgres и задать ключ доступа в настройках Vercel.</p>
  {:else if !data.authenticated}
    <p>Закрытый раздел музыкального производства.</p>
    <p class="hint" id="login-help">Для входа нужен ключ Nonstop2k. В приложении открой «Подключения» → «Скопировать ключ для сайта / Windows», затем вставь его сюда.</p>
    <form method="POST" action="?/login" class="login" novalidate><label>Ключ Nonstop2k<input name="key" type="password" autocomplete="current-password" placeholder="Вставь ключ из приложения" aria-describedby="login-help" maxlength="256" required/></label><button type="submit">Войти</button></form>
    {#if form?.error}<p role="alert">{form.error}</p>{/if}
  {:else}
    <div class="toolbar"><span>{tracks.length} песен · {jobs.filter(j => j.state === 'running').length} в обработке</span><button disabled={busy} onclick={() => run(refresh)}>Обновить</button></div>
    <p class="hint">Общая очередь для Mac и Windows. Загрузка и MVSEP выполняются подключённым обработчиком. Trello и Notion подключаются в приложении.</p>
    {#if message}<p role="status" class="message">{message}</p>{/if}
    <h2>Песни</h2><div class="toolbar"><button disabled={busy} onclick={() => run(() => batch('download'))}>↓ Скачать «В очереди»</button><button disabled={busy} onclick={() => run(() => batch('separate'))}>Разделить «Скачены»</button></div>
    {#if !tracks.length}<p>Очередь пуста. В настольном приложении подключи адрес <code>https://твой-сайт/nonstop/api</code> и нажми «Сверить с Trello».</p>{/if}
    <div class="songs">{#each tracks as track}<button class:selected={selected === track.id} onclick={() => choose(track.id)}><b>{track.title}</b><small>{track.status} · {track.labels.join(', ') || 'Нет меток инструментов'}</small></button>{/each}</div>
    {#if selected}
      <div class="box"><h2>{title(selected)}</h2><label>Источник аудио<input bind:value={source} placeholder="Ссылка из Trello или путь в папке Google Drive"/></label><label>Метки инструментов через запятую<input bind:value={labels} placeholder="Bass, Piano, Kick, Snare"/></label><div class="toolbar"><button disabled={busy} onclick={() => run(() => save())}>Сохранить</button><button disabled={busy} onclick={() => run(() => save('download'))}>↓ Скачать</button><button disabled={busy} onclick={() => run(() => save('separate'))}>Разделить →</button></div><p class="hint">Это настройки обработки. Метки и статусы исходной доски заказчика не меняются.</p></div>
    {/if}
    <h2>Очередь обработки</h2>
    {#each jobs as job}<div class="row"><b>{title(job.track_id)}</b><small>{job.plan.stage === 'download' ? 'Скачать' : 'Разделить'} · {job.state} · {job.plan.instruments.join(', ')} · {job.worker ?? 'ожидает компьютер'}</small>{#if job.error}<p>{job.error}</p>{/if}{#if job.state === 'attention'}<button disabled={busy} onclick={() => run(async () => { await api('/retry', { jobId: job.id }); await refresh(); })}>Продолжить</button>{/if}</div>{/each}
    <h2>Планирование</h2><div class="toolbar"><label>С<input type="date" bind:value={start}/></label><label>По<input type="date" bind:value={end}/></label><button disabled={busy} onclick={() => run(async () => { const p = await api('/plan', { start, end }); days = p.days; message = p.overflow.length ? `Не поместилось в план: ${p.overflow.length}` : 'Предварительный план рассчитан. Даты Trello не менялись.'; })}>Рассчитать</button></div>
    <p class="hint">Предварительный график: зал пн/ср/пт, физика 2/9/16 декабря, дедлайны до 20:00 по Кипру. Подтверждение расписания ещё требуется.</p>
    {#each days.filter(d => d.tracks.length || d.revisions?.length || d.study === 'Тест по физике') as day}<div class="row"><b>{day.date} · {day.study}</b><small>{day.work} · до 20:00</small>{#each day.revisions ?? [] as revision}<p><b>РЕВИЗИЯ · {revision.title}</b><br/>{revision.note}</p>{/each}{#each day.tracks as track}<a href={track.url} target="_blank" rel="noreferrer">{track.title} ↗</a>{/each}</div>{/each}
    <h2>Учёт оплаты</h2><p>{Object.entries(totals).map(([c, n]) => `${c}: остаток ${(n / 100).toFixed(2)}`).join(' · ') || 'Записей пока нет'}</p>
    {#if selected}<div class="box"><p>{title(selected)}</p><div class="toolbar"><label>Тип<select bind:value={kind}><option value="earned">Начислено</option><option value="paid">Получено</option><option value="adjustment">Корректировка</option></select></label><label>Сумма<input bind:value={amount} inputmode="decimal" placeholder="0.00"/></label><label>Валюта<input bind:value={currency} maxlength="3"/></label></div><label>Заметка<input bind:value={note}/></label><button disabled={busy} onclick={() => run(payment)}>Добавить запись</button></div>{/if}
    {#each payments as p}<div class="row"><b>{title(p.track_id)} · {(p.minor / 100).toFixed(2)} {p.currency}</b><small>{p.kind} · {p.note}</small></div>{/each}
  {/if}
</div>
<style>
  .n2k{color:#c6dbcd;font-size:13px;line-height:1.6}.heading,.toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px}.heading{margin-bottom:24px}.heading h1{font-size:25px;letter-spacing:1px;margin:0}.heading small{font-size:9px;letter-spacing:2px;color:#729c7f}h2{font-size:14px;color:#8dc49e;margin:27px 0 13px}p{margin:12px 0}.hint,small{font-size:11px;color:#789181}.message{border:1px solid #3c6348;padding:10px;border-radius:4px}button{background:#122018;color:#abd4b8;border:1px solid #355340;border-radius:4px;padding:8px 12px;cursor:pointer;font:inherit;font-size:11px}button:disabled{opacity:.5}.songs{display:grid;grid-template-columns:1fr 1fr;gap:6px}.songs button{text-align:left}.songs small,.row small{display:block}.songs button.selected{border-color:#a1c6a9;background:#213629}.box{border:1px solid #314d3a;padding:15px;margin-top:16px;border-radius:5px}label{display:block;font-size:11px;color:#8da996;margin:9px 0;flex:1}input,select{display:block;width:100%;margin-top:5px;padding:9px;background:#0b130e;color:#b8d5c1;border:1px solid #355340;border-radius:3px;font:inherit;font-size:12px}.row{border-top:1px solid #253c2d;padding:12px 0}.row b{font-size:12px}.row a{display:block;color:#a6cfb0;font-size:12px}.login{max-width:330px}.toolbar{flex-wrap:wrap;align-items:end}code{font-size:11px;overflow-wrap:anywhere}@media(max-width:550px){.songs{grid-template-columns:1fr}.toolbar{display:block}.toolbar button{margin:8px 0}}
</style>
