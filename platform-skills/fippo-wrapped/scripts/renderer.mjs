export const wrappedCss = `
:root{color-scheme:light dark;font:16px/1.45 Arial,sans-serif;background:#f3f5f8;color:#142440;--card:#fff;--line:#dce4ef;--accent:#2563eb;--primary:#1d4ed8;--primary-text:white}
*{box-sizing:border-box}
body{margin:0}
main,body>section{width:min(100% - 32px,780px);margin:28px auto 60px}
h1{font-size:clamp(28px,6vw,46px);letter-spacing:-.03em;line-height:1.04}
a{color:inherit}
form,.wrapped-actions,.wrapped-controls{display:flex;align-items:end;gap:12px;flex-wrap:wrap}
form[hidden]{display:none}
label{display:grid;gap:4px}
.wrapped-options label{display:flex;align-items:center}
button,input,select{font:inherit}
button,select,input[type=number]{border:1px solid var(--line);border-radius:11px;color:inherit;background:var(--card);padding:9px 13px}
button{cursor:pointer}
button:disabled{opacity:.55;cursor:default}
button[type=submit],form button{background:var(--primary);color:var(--primary-text);border-color:transparent}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.wrapped-card{display:grid;gap:14px;max-width:570px;margin:auto}
.wrapped-frame{display:block;width:min(100%,52svh);height:auto;margin:auto;border-radius:22px;border:1px solid var(--line)}
.wrapped-progress{display:flex;gap:4px}
.wrapped-progress button{min-width:0;flex:1;padding:0;border:0;border-radius:20px;height:20px;background:none;display:grid;align-items:center}
.wrapped-progress button:after{content:"";height:4px;background:var(--line);border-radius:20px}
.wrapped-progress button[aria-current]:after{background:var(--accent)}
.wrapped-controls{justify-content:space-between}
.wrapped-options,.wrapped-summary{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:12px}
.wrapped-options>*+*, .wrapped-summary>*+*{margin-top:8px}
.wrapped-options summary,.wrapped-summary summary{cursor:pointer}
.wrapped-live{margin:0;min-height:1.5em}
@media(prefers-color-scheme:dark){:root{background:#121923;color:#ecf2fb;--card:#1b2636;--line:#35455d;--accent:#79a5ff}}
`;

// The downloaded HTML uses one scene renderer for display, PNG and MP4.
export async function mountWrapped(root, report, mascotData) {
  const WIDTH = 1080;
  const HEIGHT = 1920;
  const format = new Intl.NumberFormat("ru");
  const shortDate = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", timeZone: "UTC" });
  const calendarLabels = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];
  const dayLabels = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const palettes = {
    fippi: { label: "Фиппи", bg: "#eff5ff", surface: "#fff", text: "#142440", muted: "#52647e", accent: "#245de3", tint: "#dce9ff" },
    light: { label: "Светлый", bg: "#f3f5f8", surface: "#fff", text: "#17243a", muted: "#546278", accent: "#245de3", tint: "#e1eafd" },
    dark: { label: "Тёмный", bg: "#121923", surface: "#1d2b40", text: "#f2f6fd", muted: "#acbdd5", accent: "#82aaff", tint: "#334b71" },
    accent: { label: "Акцент", bg: "#194bc7", surface: "#12368d", text: "#fff", muted: "#e0eaff", accent: "#c5e0ff", tint: "#3d67cb" },
  };
  const decodeDate = day => new Date(`${day}T00:00:00Z`);
  const printDate = day => shortDate.format(decodeDate(day));
  const first = report.runDays[0];
  const peak = report.runDays.reduce((previous, day) => !previous || day[1] > previous[1] ? day : previous, null);
  const activeDays = report.runDays.length;
  const coverage = {
    "company-history": "Личная история в журнале Fippo",
    "visible-task-feed": "Доступные события задач",
    "partial-task-feed": "Часть доступных событий задач",
  }[report.coverage];
  const byDay = new Map(report.runDays);
  const weekdayCounts = Array(7).fill(0);
  const monthCounts = Array(12).fill(0);
  for (const [day, count] of report.runDays) {
    weekdayCounts[(decodeDate(day).getUTCDay() + 6) % 7] += count;
    monthCounts[decodeDate(day).getUTCMonth()] += count;
  }

  const counts = report.counts;
  const totals = [
    ["Дней с результатами", activeDays],
    ["Задач с результатами", counts.tasksWithRuns],
    ["Принятых запусков", counts.runs],
    ["Задач создано", counts.created],
    ["Комментариев опубликовано", counts.comments],
  ];
  const scenes = [
    { type: "cover", title: "Мой год в Fippo", seconds: 3, summary: [report.name, report.company.name, report.year, coverage].filter(Boolean).join(" · ") },
    { type: "totals", title: "Год в цифрах", seconds: 4, summary: totals.map(([label, count]) => `${label}: ${format.format(count)}`).join(". ") },
    { type: "first", title: "Первый результат", seconds: 3, summary: first ? printDate(first[0]) : "За этот период принятых запусков нет" },
    { type: "calendar", title: "Дни с Fippo", seconds: 5, summary: `Дней с принятыми запусками: ${activeDays}` },
    { type: "projects", title: "Главные проекты", seconds: 5, summary: report.top.map(p => `${p.name}: ${format.format(p.count)}`).join(". ") || "Нет доступных проектов с результатами" },
    { type: "hours", title: "Рабочий ритм", seconds: 4, summary: `Запуски по часам и дням недели. Часовой пояс ${report.timeZone}` },
    { type: "peak", title: "Самый плотный день", seconds: 4, summary: peak ? `${printDate(peak[0])}, ${format.format(peak[1])} запусков` : "За этот период принятых запусков нет" },
    { type: "tasks", title: "Задачи", seconds: 4, summary: `Создано ${format.format(counts.created)}. С результатами ${format.format(counts.tasksWithRuns)}` },
    { type: "comments", title: "Обсуждения", seconds: 4, summary: `Опубликовано комментариев: ${format.format(counts.comments)}` },
    { type: "poster", title: "Итоги года", seconds: 4, summary: "Итоговая карточка Fippo Wrapped" },
  ];

  const image = new Image();
  image.src = mascotData;
  await image.decode();
  const make = (name, value, parent) => {
    const el = document.createElement(name);
    if (value) el.textContent = value;
    if (parent) parent.append(el);
    return el;
  };
  const save = (blob, name) => {
    // Keep an object URL just long enough for browser download handlers to read.
    const url = URL.createObjectURL(blob);
    const link = make("a", "", document.body);
    link.href = url;
    link.download = name;
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  const card = make("div", "", root);
  card.className = "wrapped-card";
  const progress = make("nav", "", card);
  progress.className = "wrapped-progress";
  progress.setAttribute("aria-label", "Экраны отчёта");
  const frame = make("canvas", "", card);
  frame.className = "wrapped-frame";
  frame.width = WIDTH;
  frame.height = HEIGHT;
  frame.setAttribute("role", "img");
  const ctx = frame.getContext("2d", { alpha: false });
  const controls = make("nav", "", card);
  controls.className = "wrapped-controls";
  controls.setAttribute("aria-label", "Навигация по отчёту");
  const prev = make("button", "← Назад", controls);
  const step = make("span", "", controls);
  step.setAttribute("aria-live", "polite");
  const next = make("button", "Дальше →", controls);

  const textView = make("details", "", card);
  textView.className = "wrapped-summary";
  make("summary", "Текст экрана", textView);
  const summary = make("p", "", textView);

  const settings = make("details", "", card);
  settings.className = "wrapped-options";
  settings.open = true;
  make("summary", "Скачать мой Wrapped", settings);
  const actions = make("div", "", settings);
  actions.className = "wrapped-actions";
  const theme = make("select", "", make("label", "Стиль", actions));
  for (const [key, palette] of Object.entries(palettes)) theme.append(new Option(palette.label, key));
  const keepCompany = make("input", "", make("label", "Название компании в экспорте", settings));
  keepCompany.type = "checkbox";
  keepCompany.checked = true;
  const keepProjects = make("input", "", make("label", "Названия проектов в видео", settings));
  keepProjects.type = "checkbox";
  const keepMusic = make("input", "", make("label", "Музыка в видео", settings));
  keepMusic.type = "checkbox";
  const png = make("button", "Карточка PNG", actions);
  const mp4 = make("button", "Видео MP4", actions);
  const soundtrack = make("button", "Включить звук отчёта", settings);
  soundtrack.setAttribute("aria-pressed", "false");
  make("p", coverage, settings);
  const live = make("p", "", settings);
  live.className = "wrapped-live";
  live.setAttribute("role", "status");

  const drawRect = (target, x, y, w, h, color, radius = 30) => {
    target.fillStyle = color;
    target.beginPath();
    target.roundRect(x, y, w, h, radius);
    target.fill();
  };
  const write = (target, value, x, y, size, color, { bold = false, max = 936 } = {}) => {
    target.fillStyle = color;
    target.font = `${bold ? "700" : "400"} ${size}px Arial, sans-serif`;
    target.textBaseline = "top";
    let fitted = String(value);
    // Long names wrap into the next line via heading(); single-line labels
    // keep the number column stable even with unusually long project names.
    const characters = Array.from(fitted);
    while (target.measureText(fitted).width > max && characters.length > 1) {
      characters.pop();
      fitted = `${characters.join("")}…`;
    }
    target.fillText(fitted, x, y);
  };
  const heading = (target, title, y, palette, size = 118) => {
    const words = title.split(" ");
    let row = words.shift();
    target.font = `700 ${size}px Arial`;
    for (const word of words) {
      if (target.measureText(`${row} ${word}`).width > 940) {
        write(target, row, 72, y, size, palette.text, { bold: true });
        y += size * 0.96;
        row = word;
      } else {
        row += ` ${word}`;
      }
    }
    write(target, row, 72, y, size, palette.text, { bold: true });
    return y + size + 22;
  };
  const mascot = (target, x, y, width) => {
    target.drawImage(image, x, y, width, width * image.naturalHeight / image.naturalWidth);
  };
  const metric = (target, label, amount, x, y, w, palette, size = 102) => {
    drawRect(target, x, y, w, 236, palette.surface);
    write(target, format.format(amount), x + 26, y + 22, size, palette.accent, { bold: true, max: w - 52 });
    const words = w < 500 && label.length > 23 ? label.split(" ") : [label];
    words.forEach((word, i) => write(target, word, x + 26, y + 148 + i * 32,
      w > 500 ? 45 : 30, palette.text, { bold: true, max: w - 52 }));
  };
  const chart = (target, series, labels, top, height, palette) => {
    const width = 936 / series.length;
    const max = Math.max(1, ...series);
    series.forEach((value, i) => {
      const bar = value ? Math.max(8, value / max * height) : 0;
      const x = 72 + width * i;
      drawRect(target, x, top, width - 7, height, palette.surface, 6);
      if (bar) drawRect(target, x, top + height - bar, width - 7, bar, palette.accent, 6);
      if (labels[i]) write(target, labels[i], x, top + height + 12, 24, palette.muted, { max: width - 4 });
    });
  };
  const paint = (target, scene, styleKey, sharing, time = 0) => {
    const p = palettes[styleKey];
    target.fillStyle = p.bg;
    target.fillRect(0, 0, WIDTH, HEIGHT);
    drawRect(target, 72, 78, 70, 9, p.accent, 4);
    write(target, "FIPPO WRAPPED", 159, 61, 35, p.text, { bold: true });
    write(target, String(report.year), 875, 61, 42, p.accent, { bold: true, max: 132 });
    const displayCompany = !sharing || keepCompany.checked;
    if (displayCompany) write(target, report.company.name, 72, 1726, 43, p.text, { bold: true });
    write(target, `По ${printDate(report.through)} · ${report.timeZone}`, 72, 1793, 32, p.muted);
    write(target, coverage, 72, 1843, 26, p.muted);
    if (scene.type === "poster" || scene.type === "cover") {
      const isPoster = scene.type === "poster";
      heading(target, "Мой год в Fippo", 164, p, 118);
      if (!sharing && !isPoster) write(target, report.name, 72, 363, 45, p.text, { bold: true });
      if (styleKey === "fippi") {
        const panelY = isPoster ? 332 : 491;
        drawRect(target, 72, panelY, 936, isPoster ? 551 : 903, p.tint, 46);
        const size = isPoster ? 572 : 921;
        mascot(target, (WIDTH - size) / 2, isPoster ? 347 : 518 + Math.sin(time / 500) * 12, size);
      } else if (!isPoster) {
        drawRect(target, 72, 555, 936, 770, p.surface, 46);
        write(target, String(report.year), 130, 760, 270, p.accent, { bold: true, max: 818 });
      }
      if (isPoster) {
        const y = styleKey === "fippi" ? 909 : 636;
        metric(target, totals[0][0], totals[0][1], 72, y, 936, p, 117);
        totals.slice(1).forEach(([label, count], i) => metric(target, label, count,
          72 + (i % 2) * 480, y + 253 + Math.floor(i / 2) * 246, 456, p));
      }
      return;
    }
    const y = heading(target, scene.title, 209, p);
    switch (scene.type) {
      case "totals":
        totals.forEach(([label, count], i) => metric(target, label, count, 72, 396 + i * 251, 936, p));
        break;
      case "first":
        write(target, first ? printDate(first[0]) : "Нет запусков", 72, y + 250, 133, p.accent, { bold: true });
        write(target, first ? "Первый день с принятым результатом" : "В этом году пока нет принятых запусков", 72, y + 440, 42, p.text);
        break;
      case "calendar": {
        const max = Math.max(1, peak?.[1] ?? 0);
        write(target, `${format.format(activeDays)} дней с принятыми запусками`, 72, y + 36, 44, p.text);
        calendarLabels.forEach((label, month) => {
          const x = 72 + (month % 3) * 316;
          const row = y + 146 + Math.floor(month / 3) * 265;
          const offset = (new Date(Date.UTC(report.year, month, 1)).getUTCDay() + 6) % 7;
          const numDays = new Date(Date.UTC(report.year, month + 1, 0)).getUTCDate();
          write(target, label, x, row, 37, p.text, { bold: true });
          for (let day = 1; day <= numDays; day++) {
            const key = `${report.year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
            const value = byDay.get(key) ?? 0;
            const i = offset + day - 1;
            target.globalAlpha = value ? 0.30 + 0.70 * Math.min(1, Math.sqrt(value / max)) : 1;
            drawRect(target, x + (i % 7) * 36, row + 54 + Math.floor(i / 7) * 33, 28, 27,
              value ? p.accent : key > report.through ? p.surface : p.tint, 5);
            target.globalAlpha = 1;
          }
        });
        break;
      }
      case "projects":
        write(target, "По числу принятых запусков", 72, y + 27, 38, p.muted);
        if (!report.top.length) write(target, "Нет доступных проектов с результатами", 72, y + 190, 43, p.text);
        report.top.forEach((project, i) => {
          const row = y + 118 + i * 175;
          drawRect(target, 72, row, 936, 142, p.surface);
          write(target, `${i + 1}.`, 106, row + 45, 50, p.accent, { bold: true, max: 74 });
          write(target, !sharing || keepProjects.checked ? project.name : `Проект ${i + 1}`,
            188, row + 49, 42, p.text, { bold: true, max: 611 });
          write(target, format.format(project.count), 818, row + 45, 50, p.accent, { bold: true, max: 160 });
        });
        break;
      case "hours": {
        write(target, "По часам", 72, y + 25, 45, p.text, { bold: true });
        chart(target, report.hours, report.hours.map((_, hour) => hour % 6 === 0 ? String(hour) : ""), y + 121, 352, p);
        write(target, "По дням недели", 72, y + 604, 45, p.text, { bold: true });
        chart(target, weekdayCounts, dayLabels, y + 705, 330, p);
        break;
      }
      case "peak":
        write(target, peak ? printDate(peak[0]) : "Нет запусков", 72, y + 86, 115, p.accent, { bold: true });
        write(target, peak ? `${format.format(peak[1])} принятых запусков за день` : "За выбранный период", 72, y + 236, 42, p.text);
        write(target, "По месяцам", 72, y + 447, 49, p.text, { bold: true });
        chart(target, monthCounts, calendarLabels, y + 555, 410, p);
        break;
      case "tasks":
        metric(target, "Задач создано", counts.created, 72, y + 174, 936, p, 129);
        metric(target, "Задач с результатами", counts.tasksWithRuns, 72, y + 456, 936, p, 129);
        break;
      case "comments":
        metric(target, "Комментариев опубликовано", counts.comments, 72, y + 174, 936, p, 129);
        break;
    }
  };

  let current = 0;
  const buttons = scenes.map((scene, index) => {
    const button = make("button", "", progress);
    button.setAttribute("aria-label", scene.title);
    button.addEventListener("click", () => show(index));
    return button;
  });
  const show = index => {
    current = Math.min(scenes.length - 1, Math.max(0, index));
    const scene = scenes[current];
    paint(ctx, scene, theme.value, false);
    frame.setAttribute("aria-label", `${scene.title}. ${scene.summary}`);
    summary.textContent = scene.summary;
    step.textContent = `${current + 1} / ${scenes.length}`;
    prev.disabled = current === 0;
    next.disabled = current === scenes.length - 1;
    buttons.forEach((button, i) => {
      if (i === current) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
  };
  prev.addEventListener("click", () => show(current - 1));
  next.addEventListener("click", () => show(current + 1));
  theme.addEventListener("change", () => show(current));

  const basename = `fippo-wrapped-${report.year}`;
  const exportCanvas = () => {
    const surface = document.createElement("canvas");
    surface.width = WIDTH;
    surface.height = HEIGHT;
    return surface;
  };
  png.addEventListener("click", () => {
    const surface = exportCanvas();
    const exportTheme = theme.value;
    paint(surface.getContext("2d", { alpha: false }), scenes.at(-1), exportTheme, true);
    surface.toBlob(blob => save(blob, `${basename}-${exportTheme}.png`), "image/png");
  });

  // Short original synthesised notes. Creating or resuming an AudioContext
  // always starts at a deliberate sound/video click, never at report load.
  let listening;
  const makeAudio = async () => {
    const audio = new AudioContext();
    await audio.resume();
    return audio;
  };
  const cue = (audio, destination) => {
    const time = audio.currentTime + 0.015;
    [392, 523.25, 659.25].forEach((frequency, index) => {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      const start = time + index * 0.11;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.027, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.82);
      oscillator.connect(gain).connect(destination);
      oscillator.start(start);
      oscillator.stop(start + 0.84);
    });
  };
  const stopSound = () => {
    if (listening) void listening.close();
    listening = undefined;
    soundtrack.textContent = "Включить звук отчёта";
    soundtrack.setAttribute("aria-pressed", "false");
  };
  soundtrack.addEventListener("click", async () => {
    if (listening) return stopSound();
    soundtrack.disabled = true;
    try {
      listening = await makeAudio();
      cue(listening, listening.destination);
      soundtrack.setAttribute("aria-pressed", "true");
      soundtrack.textContent = "Выключить звук отчёта";
    } catch {
      live.textContent = "Браузер не смог включить звук.";
    } finally {
      soundtrack.disabled = false;
    }
  });
  card.addEventListener("click", event => {
    if (listening && (event.target === prev || event.target === next || buttons.includes(event.target))) {
      cue(listening, listening.destination);
    }
  });
  const onVisibility = () => {
    if (document.hidden) stopSound();
  };
  document.addEventListener("visibilitychange", onVisibility);

  let stopRecording;
  mp4.addEventListener("click", async () => {
    const mimeType = keepMusic.checked ? "video/mp4;codecs=avc1,mp4a.40.2" : "video/mp4;codecs=avc1";
    if (!window.MediaRecorder?.isTypeSupported(mimeType)) {
      live.textContent = "В этом браузере нет записи MP4. Откройте скачанный HTML в актуальном Chrome.";
      return;
    }
    const surface = exportCanvas();
    const target = surface.getContext("2d", { alpha: false });
    const stream = surface.captureStream(24);
    let recorder;
    let audio;
    let lostVisibility = false;
    const interrupt = () => {
      // Canvas capture is throttled in background tabs. Cancel the attempt
      // rather than saving a video that skipped one or more chapters.
      if (document.hidden) {
        lostVisibility = true;
        stopRecording?.();
      }
    };
    const exportButtons = [mp4, png, theme, keepCompany, keepProjects, keepMusic];
    for (const button of exportButtons) button.disabled = true;
    document.addEventListener("visibilitychange", interrupt);
    try {
      const exportTheme = theme.value;
      const audioOutput = keepMusic.checked ? (audio = await makeAudio()).createMediaStreamDestination() : null;
      if (audioOutput) {
        // Keep a quiet sustained tone beneath the chapter cues. Chromium can
        // discard silence in the captured audio stream, which would otherwise
        // compress the pauses between cues and put them ahead of the scenes.
        const bed = audio.createOscillator();
        const level = audio.createGain();
        bed.type = "sine";
        bed.frequency.value = 196;
        level.gain.value = 0.006;
        bed.connect(level).connect(audioOutput);
        bed.start();
        stream.addTrack(audioOutput.stream.getAudioTracks()[0]);
      }
      const chunks = [];
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 });
      const recorded = new Promise((resolve, reject) => {
        recorder.addEventListener("dataavailable", event => chunks.push(event.data));
        recorder.addEventListener("error", event => reject(event.error));
        recorder.addEventListener("stop", () => resolve(new Blob(chunks, { type: "video/mp4" })));
      });
      paint(target, scenes[0], exportTheme, true);
      recorder.start();
      const start = performance.now();
      let sceneIndex = 0;
      let sceneStart = 0;
      let previousScene = -1;
      let lastPaint = -Infinity;
      const render = milliseconds => {
        if (recorder.state === "inactive") return;
        const elapsed = milliseconds - start;
        if (elapsed >= sceneStart + scenes[sceneIndex].seconds * 1000) {
          sceneStart += scenes[sceneIndex].seconds * 1000;
          sceneIndex++;
          if (sceneIndex === scenes.length) {
            recorder.stop();
            return;
          }
        }
        const scene = scenes[sceneIndex];
        const sceneChanged = previousScene !== sceneIndex;
        if (sceneChanged) {
          live.textContent = `Запись видео. ${sceneIndex + 1} из ${scenes.length} · ${scene.title}`;
          if (audioOutput) cue(audio, audioOutput);
          previousScene = sceneIndex;
        }
        // The stream only samples 24 frames per second. Painting every display
        // tick wastes the audio and video encoders' time on high-refresh screens.
        if (sceneChanged || elapsed - lastPaint + 1 >= 1000 / 24) {
          paint(target, scene, exportTheme, true, elapsed - sceneStart);
          lastPaint = elapsed;
        }
        requestAnimationFrame(render);
      };
      stopRecording = () => {
        lostVisibility = true;
        if (recorder.state !== "inactive") recorder.stop();
      };
      if (document.hidden) stopRecording();
      else requestAnimationFrame(render);
      const blob = await recorded;
      if (lostVisibility) live.textContent = "Видео прервано. Оставьте вкладку открытой до конца записи.";
      else if (blob.size) {
        save(blob, `${basename}-${exportTheme}.mp4`);
        live.textContent = "Видео готово.";
      } else {
        throw new Error("Пустая запись");
      }
    } catch {
      live.textContent = "Видео не удалось сохранить. Запустите запись ещё раз.";
    } finally {
      stopRecording = undefined;
      stream.getTracks().forEach(track => track.stop());
      if (audio) void audio.close();
      for (const button of exportButtons) button.disabled = false;
      document.removeEventListener("visibilitychange", interrupt);
    }
  });
  show(0);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    stopRecording?.();
    stopSound();
  };
}
