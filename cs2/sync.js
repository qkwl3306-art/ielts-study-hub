"use strict";

globalThis.CS2Sync = (() => {
  const filename = "cs2-radar-sync.json";
  const configKey = "cs2Radar.syncConfig";
  const recoveryPrefix = "CS2-1.";
  const limit = 2_000_000;

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key)); }
    catch { return null; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* Import and sync also work without persistent storage. */ }
  }

  function pick(value, fields) {
    const result = {};
    for (const field of fields.split(" ")) {
      const entry = value?.[field];
      if (entry === null || ["string", "boolean"].includes(typeof entry) || Number.isFinite(entry)) result[field] = entry;
    }
    return result;
  }

  function rows(value, fields) {
    return Array.isArray(value) ? value.slice(0, 5000).filter((row) => row && typeof row === "object")
      .map((row) => pick(row, fields)) : [];
  }

  function snapshot(value) {
    if (!value || typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))
        || !["market", "report", "radar", "holdings"].every((key) => Object.hasOwn(value, key))) {
      throw new Error("无法识别 CS2 雷达快照。");
    }
    const marketFields = "name current_index change_pct updated_at today_volume fn_index fn_change_pct first_gen_index first_gen_change_pct";
    const reportFields = "id name_cn platform entry_price buy_price sell_price suggested_bid bid_net_margin_pct volume_1d volume_7d invalidation_price gap_note";
    const radarFields = "id name_cn in_pool trade_count count_ratio change_24h_pct sell_price best_buy_platform best_ask best_sell_platform best_bid spread_pct cross_platform_diff_pct";
    const holdingFields = "id name_cn holding watching cost signal signal_level signal_reason status net_pnl net_pnl_pct mark_bid mark_platform item_day_change_pct change_7d_pct support_14d resistance_14d suggested_bid bid_saving bid_saving_pct best_buy_platform best_ask best_sell_platform best_bid cross_platform_diff_pct";
    return {
      updatedAt: value.updatedAt,
      market: value.market ? pick(value.market, marketFields) : null,
      report: value.report ? {
        ...pick(value.report, "text"),
        items: rows(value.report.items, reportFields),
        potential_items: rows(value.report.potential_items, reportFields),
      } : null,
      radar: value.radar ? {
        ...pick(value.radar, "as_of"), market: pick(value.radar.market, marketFields),
        sectors: rows(value.radar.sectors, "name category_code current_index change_index_percent change_index"),
        accumulation: rows(value.radar.accumulation, radarFields),
        sell_pressure: rows(value.radar.sell_pressure, radarFields),
      } : null,
      holdings: value.holdings ? {
        ...pick(value.holdings, "as_of"), market: pick(value.holdings.market, marketFields),
        rows: rows(value.holdings.rows, holdingFields),
      } : null,
    };
  }

  function encode(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot(value)));
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return recoveryPrefix + btoa(binary);
  }

  function decode(value) {
    try {
      let text = value.trim();
      if (text.length > limit * 1.4) throw new Error();
      if (text.startsWith(recoveryPrefix)) {
        const binary = atob(text.slice(recoveryPrefix.length).replace(/\s/g, ""));
        text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
      }
      return snapshot(JSON.parse(text));
    } catch {
      throw new Error("无法导入。请检查恢复码是否完整，或选择有效的 CS2 JSON 文件。");
    }
  }

  function config() {
    const value = read(configKey) ?? read("ieltsHub.syncConfig") ?? {};
    return { token: typeof value.token === "string" ? value.token : "",
      gistId: typeof value.gistId === "string" ? value.gistId : "" };
  }

  function credentials(token, gistId, requireId = false) {
    const value = { token: token.trim(), gistId: gistId.trim() };
    if (!/^[A-Za-z0-9_]+$/.test(value.token)) throw new Error("请输入有效的 GitHub Token。");
    if ((requireId || value.gistId) && !/^[a-f0-9]{1,64}$/i.test(value.gistId)) throw new Error("请输入有效的 Gist ID。");
    return value;
  }

  async function github(settings, method, body) {
    const suffix = settings.gistId ? "/" + encodeURIComponent(settings.gistId) : "";
    const result = await fetch("https://api.github.com/gists" + suffix, {
      method, credentials: "omit", redirect: "error", cache: "no-store",
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + settings.token,
        ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!result.ok) throw new Error("GitHub 请求失败（HTTP " + result.status + "）。请检查 Token、Gist ID 与权限。");
    return result.json();
  }

  async function secretGist(settings) {
    const gist = await github(settings, "GET");
    if (gist.public !== false) throw new Error("请选择秘密 Gist，或清空 Gist ID 来创建一个。");
    return gist;
  }

  async function upload(settings, value) {
    const content = JSON.stringify(snapshot(value), null, 2);
    if (new TextEncoder().encode(content).length >= 1_000_000) throw new Error("快照超过 Gist 单文件读取大小，请使用 JSON 下载。");
    const files = { [filename]: { content } };
    if (settings.gistId) await secretGist(settings);
    const result = await github(settings, settings.gistId ? "PATCH" : "POST",
      settings.gistId ? { files } : { public: false, description: "CS2 雷达快照", files });
    if (result.public !== false || !/^[a-f0-9]{1,64}$/i.test(result.id)) throw new Error("GitHub 未返回有效的秘密 Gist。");
    write(configKey, { token: settings.token, gistId: result.id });
    return result.id;
  }

  async function pull(settings) {
    const gist = await secretGist(settings);
    const file = gist.files?.[filename];
    if (!file || file.truncated || typeof file.content !== "string") throw new Error("Gist 中没有完整的 CS2 雷达快照。");
    const value = decode(file.content);
    write(configKey, settings);
    return value;
  }

  return { filename, config, credentials, snapshot, encode, decode, upload, pull, read, write };
})();
