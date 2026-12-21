import { RigRenderer, createRigBitmap } from "./runtime/render.js";
import { createPaintEvaluator } from "./runtime/evaluate.js";
import { createMotionPlayer, applyMotionAppearance } from "./runtime/motion.js";
import { createExpressionPlayer } from "./runtime/expression.js";
import { createVTubeMapper } from "./runtime/vtube.js";
import { createShadowVisibility } from "./runtime/shadow-visibility.js";
const $ = (id) => document.getElementById(id),
  canvas = document.querySelector("canvas");

import { unzipSync, strFromU8 } from "./runtime/fflate.js";
async function load() {
  const res = await fetch("./preview-v2.zip");
  if (!res.ok) throw Error("HTTP " + res.status);
  const reader = res.body.getReader();
  const total = Number(res.headers.get("content-length"));
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    loaded += value.length;
    chunks.push(value);
    $("status").textContent =
      "正在载入安魂曲 · " +
      (total
        ? Math.floor((100 * loaded) / total) + "%"
        : (loaded / 1e6).toFixed(1) + " MB");
  }
  $("status").textContent = "正在准备表情与动作…";
  const data = unzipSync(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  const s = JSON.parse(strFromU8(data["rig.json"]));
  const textures = await Promise.all(
    s.ids.map(async (id, i) => [
      id,
      await createRigBitmap(
        new Blob([data[i + ".png"]], { type: "image/png" }),
      ),
    ]),
  );
  return [s, new Map(textures)];
}
try {
  const [s, textures] = await load();
  for (const key of ["forms", "animations", "expressionDocs"])
    s[key] = new Map(s[key]);
  const view = new RigRenderer(canvas);
  view.setTextures(s.canvas, textures, s.layers);
  const e = createPaintEvaluator(s),
    p = createShadowVisibility(s.layers, s.shadows),
    expr = createExpressionPlayer(s.expressions, s.expressionDocs, s.vtube),
    motion = createMotionPlayer(s.motions, s.animations, s.vtube, s.parameters),
    mapper = createVTubeMapper(s.vtube);
  const defaults = Object.fromEntries(
    s.parameters.parameters.map((x) => [x.id, x.default]),
  );
  const controls = {},
    faces = {},
    input = {},
    pressed = (b, v) => b.setAttribute("aria-pressed", String(v));
  function button(parent, title, click) {
    const b = document.createElement("button");
    b.textContent = title;
    b.onclick = () => click(b);
    $(parent).append(b);
    return b;
  }
  const featured = [
    "smile",
    "shy",
    "surprised",
    "wink",
    "EXP_DotEyes",
    "EXP_Dizzy",
    "POSE_HoldHammer",
    "POSE_SipKetchup",
  ];
  for (const item of s.expressions.expressions) {
    const id = item.id,
      b = button(featured.includes(id) ? "faces" : "more", item.name, (b) =>
        pressed(b, expr.toggle(id)),
      );
    pressed(b, false);
    faces[id] = b;
  }
  for (const item of s.motions.motions
    .filter((m) => m.role === "trigger")
    .reverse()) {
    const b = button(
      "actions",
      item.id === "ACT_HammerBonk" ? "锅底敲屏" : item.name,
      () => motion.trigger(item.id),
    );
    if (item.id === "ACT_HammerBonk") b.className = "primary";
  }
  for (const [id, name, m, v] of [
    ["FaceAngleX", "转头", 21, 0],
    ["FaceAngleY", "俯仰", 23, 0],
    ["FaceAngleZ", "歪头", 15, 0],
    ["MouthOpen", "嘴巴", 0.72, 0.08],
  ]) {
    const row = document.createElement("label");
    row.innerHTML =
      name +
      '<input type="range" min="' +
      (id === "MouthOpen" ? 0 : -m) +
      '" max="' +
      m +
      '" step="' +
      (m < 1 ? 0.01 : 1) +
      '"><output></output>';
    $("sliders").append(row);
    const range = row.querySelector("input");
    controls[id] = (value) => {
      range.value = value;
      row.lastChild.value = range.value;
      input[id] = +range.value;
    };
    range.oninput = () => controls[id](range.value);
    controls[id](v);
  }
  let physics = true,
    follow = true;
  const followBtn = button("toggles", "随动", (b) =>
      pressed(b, (follow = !follow)),
    ),
    physBtn = button("toggles", "物理", (b) =>
      pressed(b, (physics = !physics)),
    ),
    idleBtn = button("toggles", "呼吸", (b) => {
      motion.setIdleTrackEnabled(
        "breath",
        !motion.isIdleTrackEnabled("breath"),
      );
      pressed(b, motion.isIdleTrackEnabled("breath"));
    });
  function reset() {
    expr.reset();
    motion.reset();
    mapper.reset();
    for (const b of Object.values(faces)) pressed(b, false);
    for (const [id, set] of Object.entries(controls))
      set(id === "MouthOpen" ? 0.08 : 0);
    physics = follow = true;
    for (const b of [followBtn, physBtn, idleBtn]) pressed(b, true);
  }
  button("toggles", "复位", reset);
  reset();
  function move(ev) {
    if (!follow) return;
    const r = canvas.getBoundingClientRect();
    controls.FaceAngleX(((ev.clientX - r.left) / r.width - 0.5) * 42);
    controls.FaceAngleY((0.5 - (ev.clientY - r.top) / r.height) * 46);
  }
  canvas.onpointermove = canvas.onpointerdown = move;
  // Read the configured keyboard combinations from the model.
  const held = new Set();
  const bindings = new Map();
  for (const key of s.vtube.Hotkeys) {
    if (!key.IsActive) continue;
    const { Trigger1, Trigger2 } = key.Triggers;
    const id = key.File.split(".")[0];
    const run = {
      ToggleExpression: () => faces[id]?.click(),
      TriggerAnimation: () => motion.trigger(id),
      RemoveAllExpressions: () => {
        expr.setActive([]);
        for (const b of Object.values(faces)) pressed(b, false);
      },
      ChangeIdleAnimation: () => {
        motion.setIdleTrackEnabled("breath", true);
        pressed(idleBtn, true);
      },
    }[key.Action];
    if (run) bindings.set(Trigger1 + "+" + Trigger2, run);
  }
  const code = (ev) => ev.code.replace(/^Key/, "").replace(/^Digit/, "N");
  window.addEventListener("keydown", (ev) => {
    if (ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing)
      return;
    const k = code(ev);
    for (const first of held) bindings.get(first + "+" + k)?.();
    held.add(k);
  });
  window.addEventListener("keyup", (ev) => held.delete(code(ev)));
  window.addEventListener("blur", () => held.clear());
  let last = 0,
    rect;
  function resize() {
    const ratio = canvas.clientWidth / canvas.clientHeight,
      scale = Math.min(
        devicePixelRatio,
        1200 / Math.max(canvas.clientWidth, canvas.clientHeight),
      );
    view.renderer.setSize(
      Math.round(canvas.clientWidth * scale),
      Math.round(canvas.clientHeight * scale),
      false,
    );
    const h = Math.max(4250, 3970 / ratio),
      w = ratio * h;
    rect = { x0: 1320 - w / 2, y0: 2048 - h / 2, width: w, height: h };
  }
  resize();
  window.onresize = resize;
  function draw(t) {
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    motion.step(dt);
    expr.step(dt);
    const params = {};
    motion.apply(params, defaults, mapper.map(input, { dt }));
    expr.apply(params, defaults);
    const frame = p.apply(
      applyMotionAppearance(
        e.evaluate(params, {
          dt,
          applyPhysics: physics,
          includeHiddenGeometry: true,
          readonlyBuffers: true,
        }),
        s.layers,
        motion.appearance(),
      ),
      {},
    );
    view.renderFrame(frame, rect, s.layers, s.deformers.layerOverrides);
    $("status").hidden = true;
    $("poster").hidden = true;
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
} catch (err) {
  $("status").textContent =
    "加载失败，请检查网络或使用支持 WebGL 2 的新版浏览器。";
  console.error(err);
}
