"use strict";

const byId = (id) => document.getElementById(id);
const cash = (value) => Number.isFinite(value) ? "¥" + value.toFixed(2) : null;
const pct = (value) => Number.isFinite(value) ? (value > 0 ? "+" : "") + value.toFixed(2) + "%" : null;
const time = (value) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("zh-CN") : "";
const cacheKey = "cs2Radar.latestSnapshot";

function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function metrics(values, container = el("div", null, "metrics")) {
  for (const [label, value] of values) {
    if (value === null || value === undefined || value === "") continue;
    const metric = el("span", label + " ", "metric");
    metric.append(el("strong", value));
    container.append(metric);
  }
  return container;
}

function cards(id, rows, description, render) {
  const target = byId(id);
  if (!rows?.length) {
    target.replaceChildren(el("p", description, "muted"));
    return;
  }
  target.replaceChildren(...rows.map((row) => {
    const card = el("article");
    card.append(el("h4", row.name_cn || "饰品"), ...render(row));
    return card;
  }));
}

function recommendation(row) {
  return [metrics([
    ["参考在售", cash(row.entry_price) && [row.platform, cash(row.entry_price)].filter(Boolean).join(" ")],
    ["建议挂单", cash(row.suggested_bid)], ["挂单净空间", pct(row.bid_net_margin_pct)],
    ["观察线", cash(row.invalidation_price)],
  ]), ...(row.gap_note ? [el("p", row.gap_note, "muted")] : [])];
}

function anomaly(row) {
  return [metrics([
    ["范围", row.in_pool ? "池内" : "全市场"], ["24 小时成交", row.trade_count],
    ["在售变化", pct(row.count_ratio)], ["24 小时涨跌", pct(row.change_24h_pct)],
    ["最低在售", cash(row.best_ask ?? row.sell_price)], ["价差", pct(row.cross_platform_diff_pct)],
  ])];
}

function position(row) {
  const badge = row.signal ? el("span", row.signal, "badge") : null;
  if (badge && ["danger", "avoid", "take_profit", "bid_wait", "hold_strong", "buy_signal", "neutral"].includes(row.signal_level)) {
    badge.classList.add(row.signal_level);
  }
  const reason = row.signal_reason || row.status;
  return [
    ...(badge ? [badge] : []), ...(reason ? [el("p", reason, "muted")] : []),
    metrics([["类型", row.holding ? "持仓" : "关注"], ["净收益", pct(row.net_pnl_pct)],
      ["建议挂单", cash(row.suggested_bid)], ["支撑", cash(row.support_14d)], ["阻力", cash(row.resistance_14d)],
      ["最低在售", row.best_buy_platform && cash(row.best_ask) && row.best_buy_platform + " " + cash(row.best_ask)],
      ["最高求购", row.best_sell_platform && cash(row.best_bid) && row.best_sell_platform + " " + cash(row.best_bid)],
      ["价差", pct(row.cross_platform_diff_pct)]]),
  ];
}

function render(value) {
  const { report, radar, holdings, market } = value || {};
  byId("updated").textContent = value ? "快照导出于 " + time(value.updatedAt) : "尚未导入快照";
  byId("market").replaceChildren();
  metrics([["饰品指数", market?.current_index], ["大盘涨跌", pct(market?.change_pct)],
    ["当日成交", market?.today_volume]], byId("market"));
  cards("tier-a", report?.items, "暂无 A 级推荐。", recommendation);
  cards("tier-b", report?.potential_items, "暂无 B 级观察品种。", recommendation);
  byId("radar-time").textContent = time(radar?.as_of);
  const sectors = radar?.sectors || [];
  const excerpts = sectors.length > 10 ? [...sectors.slice(0, 5), ...sectors.slice(-5)] : sectors;
  byId("sectors").replaceChildren(...excerpts.map((row) =>
    el("span", [row.name || row.category_code, pct(row.change_index_percent)].filter(Boolean).join(" "))));
  cards("accumulation", radar?.accumulation, "暂无吸筹异动。", anomaly);
  cards("sell-pressure", radar?.sell_pressure, "暂无抛压预警。", anomaly);
  byId("holdings-time").textContent = time(holdings?.as_of);
  cards("position-rows", holdings?.rows, "暂无持仓或关注诊断。", position);
}

function accept(value, message) {
  render(value);
  CS2Sync.write(cacheKey, value);
  byId("import-panel").open = false;
  byId("status").textContent = message;
}

const settings = CS2Sync.config();
byId("token").value = settings.token;
byId("gist").value = settings.gistId;
const previous = CS2Sync.read(cacheKey);
try {
  render(previous ? CS2Sync.snapshot(previous) : null);
  if (previous) byId("import-panel").open = false;
} catch {
  render(null);
}

byId("gist-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const control = event.submitter;
  control.disabled = true;
  byId("status").textContent = "正在读取秘密 Gist…";
  try {
    const settings = CS2Sync.credentials(byId("token").value, byId("gist").value, true);
    accept(await CS2Sync.pull(settings), "已从秘密 Gist 更新。");
  } catch (error) {
    byId("status").textContent = error.message;
  } finally {
    control.disabled = false;
  }
});

byId("recovery-form").addEventListener("submit", (event) => {
  event.preventDefault();
  try {
    accept(CS2Sync.decode(byId("recovery").value), "恢复码已导入。");
    byId("recovery").value = "";
  } catch (error) {
    byId("status").textContent = error.message;
  }
});

byId("json-file").addEventListener("change", async (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  if (!file) return;
  try {
    if (file.size > 2_000_000) throw new Error("文件太大，请选择 CS2 快照 JSON。");
    accept(CS2Sync.decode(await file.text()), "JSON 快照已导入。");
  } catch (error) {
    byId("status").textContent = error.message;
  } finally {
    input.value = "";
  }
});
