(() => {
  "use strict";

  const DESSERTS = [
    { id: 0, name: "草莓小塔", icon: "ic-tart" },
    { id: 1, name: "抹茶瑞士卷", icon: "ic-roll" },
    { id: 2, name: "焦糖布丁", icon: "ic-pudding" },
    { id: 3, name: "莓果圣代", icon: "ic-parfait" },
    { id: 4, name: "紫罗兰马卡龙", icon: "ic-macaron" }
  ];

  const ROUND_SECONDS = 60;
  const MAX_SLOTS = 8;
  const PATIENCE_BY_LEVEL = [11, 9.5, 8];
  const SPAWN_DELAY = 900;
  const BASE_POINTS = 10;
  const STORAGE_KEY = "lavender-parlour-best";
  const LIFE_COOLDOWN = 2200;

  const el = {
    gateView: document.getElementById("gateView"),
    shopView: document.getElementById("shopView"),
    resultView: document.getElementById("resultView"),
    doorBtn: document.getElementById("doorBtn"),
    enterBtn: document.getElementById("enterBtn"),
    curtain: document.getElementById("curtain"),
    curtainBtn: document.getElementById("curtainBtn"),
    stage: document.getElementById("stage"),
    seats: Array.from(document.querySelectorAll(".seat")),
    floaters: document.getElementById("floaters"),
    score: document.getElementById("scoreValue"),
    combo: document.getElementById("comboValue"),
    comboMult: document.getElementById("comboMult"),
    comboBlock: document.querySelector(".hud-combo"),
    hearts: Array.from(document.querySelectorAll(".heart")),
    heartsWrap: document.getElementById("hearts"),
    time: document.getElementById("timeValue"),
    timeBar: document.getElementById("timeBar"),
    timeBlock: document.querySelector(".hud-time"),
    muteBtn: document.getElementById("muteBtn"),
    trayStatus: document.getElementById("trayStatus"),
    dessertBtns: Array.from(document.querySelectorAll(".dessert")),
    live: document.getElementById("live"),
    resultScore: document.getElementById("resultScore"),
    resultServed: document.getElementById("resultServed"),
    resultCombo: document.getElementById("resultCombo"),
    resultBest: document.getElementById("resultBest"),
    resultNote: document.getElementById("resultNote"),
    resultKicker: document.getElementById("resultKicker"),
    againBtn: document.getElementById("againBtn"),
    backBtn: document.getElementById("backBtn")
  };

  const state = {
    phase: "gate",
    score: 0,
    combo: 0,
    bestCombo: 0,
    served: 0,
    lives: 3,
    timeLeft: ROUND_SECONDS,
    picked: null,
    slots: [],
    muted: false,
    lastPenaltyAt: -Infinity,
    timers: new Set(),
    rafId: 0,
    lastFrame: 0
  };

  function later(fn, ms) {
    const id = window.setTimeout(() => {
      state.timers.delete(id);
      fn();
    }, ms);
    state.timers.add(id);
    return id;
  }

  function clearTimers() {
    state.timers.forEach((id) => window.clearTimeout(id));
    state.timers.clear();
    if (state.rafId) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
  }

  /* ── 音效：极轻的合成音，不加载任何外部文件 ── */
  let audioCtx = null;

  function tone(freq, duration, type, gainValue) {
    if (state.muted) return;
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type || "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, audioCtx.currentTime);
      gain.gain.linearRampToValueAtTime(gainValue || 0.055, audioCtx.currentTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + duration);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + duration + 0.02);
    } catch (err) {
      /* 音频不可用时静默降级 */
    }
  }

  const sfx = {
    pick: () => tone(660, 0.1, "sine", 0.04),
    good: () => { tone(784, 0.1, "sine", 0.05); later(() => tone(988, 0.14, "sine", 0.045), 90); },
    bad: () => tone(196, 0.22, "triangle", 0.05),
    lose: () => { tone(330, 0.16, "triangle", 0.05); later(() => tone(247, 0.24, "triangle", 0.05), 130); },
    end: () => { tone(523, 0.16, "sine", 0.05); later(() => tone(659, 0.16, "sine", 0.05), 150); later(() => tone(784, 0.28, "sine", 0.05), 300); }
  };

  function announce(text) {
    el.live.textContent = text;
  }

  /* ── 界面同步 ── */

  function renderHud() {
    el.score.textContent = String(state.score);
    el.combo.textContent = String(state.combo);
    const multiplier = 1 + Math.floor(state.combo / 3);
    el.comboMult.textContent = "×" + multiplier;
    el.comboBlock.classList.toggle("is-cold", state.combo === 0);
    const seconds = Math.max(0, Math.ceil(state.timeLeft));
    el.time.textContent = String(seconds);
    el.timeBlock.classList.toggle("is-low", seconds <= 10);
    el.timeBar.style.transform = "scaleX(" + Math.max(0, state.timeLeft / ROUND_SECONDS) + ")";
    el.hearts.forEach((heart, index) => {
      heart.classList.toggle("is-lost", index >= state.lives);
    });
    el.heartsWrap.setAttribute("aria-label", "还剩 " + state.lives + " 条耐心");
  }

  function renderTrayStatus(text) {
    el.trayStatus.textContent = text;
  }

  function selectDessert(index) {
    if (state.phase !== "playing") return;
    if (state.picked === index) {
      state.picked = null;
      el.dessertBtns.forEach((btn) => btn.setAttribute("aria-pressed", "false"));
      renderTrayStatus("先挑一份甜品，再点桌上的小客人");
      return;
    }
    state.picked = index;
    el.dessertBtns.forEach((btn, i) => btn.setAttribute("aria-pressed", String(i === index)));
    renderTrayStatus("拿好了" + DESSERTS[index].name + "，点一位在等的小客人");
    sfx.pick();
  }

  /* ── 顾客与订单 ── */

  function makeSlots() {
    state.slots = el.seats.map((seatEl, index) => ({
      index,
      seatEl,
      btn: seatEl.querySelector(".seat-btn"),
      orderEl: seatEl.querySelector(".order"),
      iconEl: seatEl.querySelector(".order-icon use"),
      nameEl: seatEl.querySelector(".order-name"),
      fillEl: seatEl.querySelector(".order-fill"),
      active: false,
      dessert: null,
      patience: 0,
      maxPatience: 0,
      deadline: 0,
      leaving: false
    }));
  }

  function freeSlots() {
    return state.slots.filter((slot) => !slot.active && !slot.leaving);
  }

  function spawnGuest() {
    if (state.phase !== "playing") return;
    const free = freeSlots();
    if (!free.length) return;
    const slot = free[Math.floor(Math.random() * free.length)];
    const dessert = DESSERTS[Math.floor(Math.random() * DESSERTS.length)];
    const patienceBase = PATIENCE_BY_LEVEL[Math.min(PATIENCE_BY_LEVEL.length - 1, Math.floor(state.served / 8))];
    const maxPatience = Math.max(6, patienceBase - Math.random() * 1.6);

    slot.active = true;
    slot.dessert = dessert;
    slot.maxPatience = maxPatience;
    slot.patience = maxPatience;
    slot.deadline = performance.now() + maxPatience * 1000;
    slot.leaving = false;

    slot.seatEl.classList.add("is-waiting");
    slot.seatEl.classList.remove("is-served", "is-hurry");
    slot.orderEl.hidden = false;
    slot.iconEl.setAttribute("href", "#" + dessert.icon);
    slot.nameEl.textContent = dessert.name;
    slot.fillEl.style.transform = "scaleX(1)";
    slot.btn.setAttribute("aria-label", "上菜给这里的客人，他要" + dessert.name);
  }

  function clearSlot(slot) {
    slot.active = false;
    slot.leaving = false;
    slot.dessert = null;
    slot.seatEl.classList.remove("is-waiting", "is-hurry", "is-served");
    slot.orderEl.hidden = true;
    slot.btn.setAttribute("aria-label", "这里的座位暂时空着");
  }

  function releaseSlot(slot, delay) {
    slot.leaving = true;
    slot.orderEl.hidden = true;
    later(() => clearSlot(slot), delay);
  }

  function floatText(slot, text, isBad) {
    const node = document.createElement("span");
    node.className = "floater" + (isBad ? " is-bad" : "");
    node.textContent = text;
    node.style.left = (slot.seatEl.offsetLeft + slot.seatEl.offsetWidth / 2) / el.stage.clientWidth * 100 + "%";
    node.style.top = (slot.seatEl.offsetTop + slot.seatEl.offsetHeight * 0.1) / el.stage.clientHeight * 100 + "%";
    el.floaters.appendChild(node);
    later(() => node.remove(), 1050);
  }

  function serve(slot) {
    if (!slot.active || slot.leaving) {
      if (state.picked !== null) renderTrayStatus("这桌还没有客人，换一张冒订单的桌子");
      return;
    }
    if (state.picked === null) {
      renderTrayStatus("先在甜品台挑一份甜品，再上菜");
      slot.seatEl.animate(
        [{ transform: "scale(1)" }, { transform: "scale(1.04)" }, { transform: "scale(1)" }],
        { duration: 260, easing: "ease-in-out" }
      );
      return;
    }

    if (state.picked === slot.dessert.id) {
      state.combo += 1;
      state.bestCombo = Math.max(state.bestCombo, state.combo);
      state.served += 1;
      const multiplier = 1 + Math.floor((state.combo - 1) / 3);
      const gain = BASE_POINTS * multiplier;
      state.score += gain;
      floatText(slot, "+" + gain + (multiplier > 1 ? " ×" + multiplier : ""), false);
      slot.seatEl.classList.add("is-served");
      sfx.good();
      announce("送对了，营业额 " + state.score);
      state.picked = null;
      el.dessertBtns.forEach((btn) => btn.setAttribute("aria-pressed", "false"));
      renderTrayStatus(state.combo > 2 ? "连击 ×" + state.combo + "，节奏很好" : "送对了，继续");
      releaseSlot(slot, 320);
      later(spawnGuest, SPAWN_DELAY);
    } else {
      state.combo = 0;
      floatText(slot, "不是这份", true);
      el.stage.classList.add("is-wrong");
      later(() => el.stage.classList.remove("is-wrong"), 360);
      sfx.bad();
      announce("送错了，连击中断");
      renderTrayStatus("客人要的是" + slot.dessert.name + "，再看一眼订单");
      state.picked = null;
      el.dessertBtns.forEach((btn) => btn.setAttribute("aria-pressed", "false"));
      slot.patience = Math.max(0, slot.patience - 1.4);
      slot.deadline = performance.now() + slot.patience * 1000;
    }
    renderHud();
  }

  function timeoutGuest(slot) {
    if (!slot.active || slot.leaving) return;
    const now = performance.now();
    if (now - state.lastPenaltyAt < LIFE_COOLDOWN) {
      releaseSlot(slot, 200);
      return;
    }
    state.lastPenaltyAt = now;
    state.combo = 0;
    state.lives -= 1;
    floatText(slot, "等太久了", true);
    sfx.lose();
    announce("客人走了一位，还剩 " + Math.max(0, state.lives) + " 条耐心");
    releaseSlot(slot, 200);
    // 同时超时的其他客人补一点耐心，避免一口气掉光
    state.slots.forEach((other) => {
      if (other === slot || !other.active || other.leaving) return;
      other.deadline = Math.max(other.deadline, now + 2600);
      other.maxPatience = Math.max(other.maxPatience, 2.6);
    });
    renderHud();
    if (state.lives <= 0) {
      endRound("hearts");
      return;
    }
    later(() => {
      const waiting = state.slots.filter((s) => s.active && !s.leaving).length;
      if (waiting < 3) spawnGuest();
    }, SPAWN_DELAY);
  }

  /* ── 主循环 ── */

  function frame(now) {
    if (state.phase !== "playing") return;
    const delta = state.lastFrame ? (now - state.lastFrame) / 1000 : 0;
    state.lastFrame = now;
    state.timeLeft = Math.max(0, state.timeLeft - delta);

    state.slots.forEach((slot) => {
      if (!slot.active || slot.leaving) return;
      const remaining = Math.max(0, (slot.deadline - now) / 1000);
      const ratio = slot.maxPatience > 0 ? remaining / slot.maxPatience : 0;
      slot.fillEl.style.transform = "scaleX(" + ratio.toFixed(3) + ")";
      slot.seatEl.classList.toggle("is-hurry", ratio <= 0.34);
      if (remaining <= 0) timeoutGuest(slot);
    });

    renderHud();

    if (state.timeLeft <= 0) {
      endRound("time");
      return;
    }
    state.rafId = window.requestAnimationFrame(frame);
  }

  function scheduleSpawns() {
    const tick = () => {
      if (state.phase !== "playing") return;
      const waiting = state.slots.filter((s) => s.active && !s.leaving).length;
      if (waiting < 3) spawnGuest();
      later(tick, SPAWN_DELAY);
    };
    later(tick, 300);
  }

  /* ── 回合控制 ── */

  function startRound() {
    clearTimers();
    state.phase = "playing";
    state.score = 0;
    state.combo = 0;
    state.bestCombo = 0;
    state.served = 0;
    state.lives = 3;
    state.timeLeft = ROUND_SECONDS;
    state.picked = null;
    state.lastFrame = 0;
    state.lastPenaltyAt = -Infinity;
    state.slots.forEach(clearSlot);
    el.floaters.textContent = "";
    el.dessertBtns.forEach((btn) => btn.setAttribute("aria-pressed", "false"));
    el.curtain.hidden = true;
    el.resultView.hidden = true;
    renderHud();
    renderTrayStatus("先挑一份甜品，再点桌上的小客人");
    spawnGuest();
    spawnGuest();
    scheduleSpawns();
    state.rafId = window.requestAnimationFrame(frame);
    announce("开始营业，客人在等甜品");
  }

  function showShop() {
    el.gateView.hidden = true;
    el.shopView.hidden = false;
    fitStage();
    el.resultView.hidden = true;
    el.curtain.hidden = false;
    state.phase = "ready";
    state.slots.forEach(clearSlot);
    state.timeLeft = ROUND_SECONDS;
    renderHud();
    el.curtainBtn.focus({ preventScroll: true });
  }

  function showGate() {
    clearTimers();
    state.phase = "gate";
    el.shopView.hidden = true;
    el.resultView.hidden = true;
    el.gateView.hidden = false;
    el.enterBtn.focus({ preventScroll: true });
  }

  function loadBest() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const value = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (err) {
      return 0;
    }
  }

  function saveBest(value) {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(value));
    } catch (err) {
      /* 隐私模式下无法写盘时忽略 */
    }
  }

  function rateNote(score, served) {
    if (score >= 320) return "满座都在夸你，这间甜品屋今天像过节一样热闹。";
    if (score >= 200) return "忙而不乱，小客人们吃得心满意足。";
    if (score >= 100) return "稳住了节奏，再多留意几眼订单会更好。";
    if (served === 0) return "还没送出一份甜品，下次先从甜品台挑一份试试。";
    return "有点手忙脚乱，不过客人们还愿意再来。";
  }

  function endRound(reason) {
    if (state.phase !== "playing") return;
    state.phase = "over";
    clearTimers();
    state.slots.forEach(clearSlot);
    sfx.end();

    const best = loadBest();
    const isNewBest = state.score > best;
    const finalBest = isNewBest ? state.score : best;
    if (isNewBest) saveBest(state.score);

    el.resultScore.textContent = String(state.score);
    el.resultServed.textContent = String(state.served);
    el.resultCombo.textContent = String(state.bestCombo);
    el.resultBest.textContent = String(finalBest);
    el.resultKicker.textContent = reason === "hearts" ? "客人走光了" : "营业结束";
    el.resultNote.textContent = (isNewBest ? "刷新了本机最佳纪录。" : "") + rateNote(state.score, state.served);
    el.resultView.hidden = false;
    el.againBtn.focus({ preventScroll: true });
    announce("营业结束，营业额 " + state.score);
  }

  /* ── 事件绑定 ── */

  el.doorBtn.addEventListener("click", showShop);
  el.enterBtn.addEventListener("click", showShop);
  el.curtainBtn.addEventListener("click", startRound);
  el.againBtn.addEventListener("click", startRound);
  el.backBtn.addEventListener("click", showGate);

  el.dessertBtns.forEach((btn, index) => {
    btn.addEventListener("click", () => selectDessert(index));
  });

  el.seats.forEach((seatEl) => {
    const btn = seatEl.querySelector(".seat-btn");
    btn.addEventListener("click", () => {
      const slot = state.slots.find((s) => s.seatEl === seatEl);
      if (slot) serve(slot);
    });
  });

  el.muteBtn.addEventListener("click", () => {
    state.muted = !state.muted;
    el.muteBtn.setAttribute("aria-pressed", String(state.muted));
    el.muteBtn.textContent = state.muted ? "声音 关" : "声音 开";
  });

  document.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key >= "1" && event.key <= "5") {
      const index = Number.parseInt(event.key, 10) - 1;
      if (state.phase === "playing" && el.dessertBtns[index]) {
        event.preventDefault();
        selectDessert(index);
      }
      return;
    }
    if (event.key === "Tab") {
      const seatEl = document.activeElement && document.activeElement.closest
        ? document.activeElement.closest(".seat")
        : null;
      if (seatEl) {
        const slot = state.slots.find((s) => s.seatEl === seatEl);
        if (slot && slot.active && state.picked !== null) {
          event.preventDefault();
          serve(slot);
        }
      }
      return;
    }
    if (event.key === "Escape" && state.picked !== null) {
      state.picked = null;
      el.dessertBtns.forEach((btn) => btn.setAttribute("aria-pressed", "false"));
      renderTrayStatus("先挑一份甜品，再点桌上的小客人");
    }
  });

  function fitStage() {
    const wrap = el.stage.parentElement;
    if (!wrap) return;
    const availW = wrap.clientWidth;
    const availH = wrap.clientHeight;
    if (!availW || !availH) return;
    const width = Math.min(availW, availH * (2816 / 1584));
    el.stage.style.width = Math.floor(width) + "px";
  }

  window.addEventListener("resize", () => {
    fitStage();
    if (state.phase === "playing") renderHud();
  });

  makeSlots();
  state.slots.forEach((slot) => {
    slot.btn.setAttribute("aria-label", "这里的座位暂时空着");
  });
  renderHud();
  fitStage();
})();
