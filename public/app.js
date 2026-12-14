let dailyChart;
let weeklyChart;
let postgradDailyChart;
let postgradDowChart;
let mediaDailyChart;

const urlParams = new URLSearchParams(window.location.search);
const initialProgramParam = (urlParams.get("program") || "").toLowerCase();
let currentProgram = ["undergrad", "postgrad", "media"].includes(initialProgramParam)
  ? initialProgramParam
  : "undergrad";
const isDemoMode = urlParams.get("demo") === "1" || urlParams.get("demo") === "true";

let pgHorizonDays = 14;
let pgCustomTarget = Number(localStorage.getItem("pgMonthlyTarget") || 0) || null;
let pgQueueFilter = "ALL";
let lastPostgradData = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function renderTable(containerId, rows, options = {}) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const highlightNames = new Set((options.highlightNames || []).map((s) => s.toLowerCase()));
  const html = `
    <table>
      <thead><tr><th>Nhóm</th><th>Leads</th></tr></thead>
      <tbody>
        ${(rows || [])
          .map((r) => {
            const shouldHighlight = highlightNames.has((r.name || "").toLowerCase());
            const cls = shouldHighlight ? "class=\"row-highlight\"" : "";
            return `<tr ${cls}><td>${r.name}</td><td>${r.leads}</td></tr>`;
          })
          .join("")}
      </tbody>
    </table>
  `;
  container.innerHTML = html;
}

function renderOwnerPerformance(containerId, rows) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const palette = ["#2563eb", "#16a34a", "#f59e0b", "#ef4444"];
  const html = (rows || [])
    .map((r) => {
      const top = (r.byStatus || []).slice(0, 4);
      const bars = top
        .map((s, i) => {
          const pct = r.total > 0 ? (s.leads / r.total) * 100 : 0;
          return `<div class="perf-seg" style="width:${pct.toFixed(2)}%;background:${palette[i % palette.length]}" title="${s.status}: ${s.leads}"></div>`;
        })
        .join("");
      const legend = top
        .map((s, i) => `<span class="perf-legend-item"><i style="background:${palette[i % palette.length]}"></i>${s.status}: ${s.leads}</span>`)
        .join("");
      return `
        <div class="perf-row">
          <div class="perf-head"><strong>${r.owner}</strong><span>${r.total} leads</span></div>
          <div class="perf-bar">${bars}</div>
          <div class="perf-legend">${legend}</div>
        </div>
      `;
    })
    .join("");
  container.innerHTML = html;
}

function renderUndergradCharts(data) {
  const dailyCtx = document.getElementById("dailyChart").getContext("2d");
  const weeklyCtx = document.getElementById("weeklyChart").getContext("2d");
  if (dailyChart) dailyChart.destroy();
  if (weeklyChart) weeklyChart.destroy();

  dailyChart = new Chart(dailyCtx, {
    type: "line",
    data: {
      labels: (data.series?.daily || []).map((d) => d.date),
      datasets: [{ label: "Leads", data: (data.series?.daily || []).map((d) => d.leads), borderColor: "#2563eb", backgroundColor: "rgba(37,99,235,0.2)", fill: true, tension: 0.25 }],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });

  weeklyChart = new Chart(weeklyCtx, {
    type: "bar",
    data: {
      labels: (data.series?.weekly || []).map((d) => d.week),
      datasets: [{ label: "Leads/Week", data: (data.series?.weekly || []).map((d) => d.leads), backgroundColor: "#16a34a" }],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderPostgradCharts(data) {
  const el = document.getElementById("postgradDailyChart");
  if (el) {
    const ctx = el.getContext("2d");
    if (postgradDailyChart) postgradDailyChart.destroy();

    const actualSeries = data.series?.daily || [];
    const forecastSeries = data.forecast?.daily || [];
    const labels = [
      ...actualSeries.map((d) => d.date),
      ...forecastSeries.map((d) => d.date),
    ];

    const actualValues = [
      ...actualSeries.map((d) => d.leads),
      ...forecastSeries.map(() => null),
    ];

    const lastActual = actualSeries.length > 0 ? actualSeries[actualSeries.length - 1].leads : null;
    const forecastPad = actualSeries.map((_, idx) => (idx === actualSeries.length - 1 ? lastActual : null));
    const predictedValues = [...forecastPad, ...forecastSeries.map((d) => d.predicted)];
    const upperValues = [...forecastPad, ...forecastSeries.map((d) => d.upper)];
    const lowerValues = [...forecastPad, ...forecastSeries.map((d) => d.lower)];

    const requiredDaily = data.forecast?.pacing?.requiredDailyRate || 0;
    const datasets = [
      {
        label: "Thực tế",
        data: actualValues,
        borderColor: "#1d4ed8",
        backgroundColor: "rgba(29, 78, 216, 0.14)",
        fill: true,
        tension: 0.25,
        pointRadius: 2.5,
      },
      {
        label: "Cận trên (P90)",
        data: upperValues,
        borderColor: "rgba(13, 148, 136, 0.25)",
        backgroundColor: "rgba(20, 184, 166, 0.14)",
        borderDash: [3, 3],
        pointRadius: 0,
        fill: "+1",
        tension: 0.25,
      },
      {
        label: "Cận dưới (P10)",
        data: lowerValues,
        borderColor: "rgba(13, 148, 136, 0.25)",
        backgroundColor: "transparent",
        borderDash: [3, 3],
        pointRadius: 0,
        fill: false,
        tension: 0.25,
      },
      {
        label: `Dự báo (${forecastSeries.length} ngày tới)`,
        data: predictedValues,
        borderColor: "#0d9488",
        backgroundColor: "transparent",
        borderWidth: 2.5,
        borderDash: [6, 4],
        pointRadius: 2.5,
        fill: false,
        tension: 0.25,
      },
    ];

    if (requiredDaily > 0) {
      datasets.push({
        label: `Nhịp cần đạt (${requiredDaily}/ngày)`,
        data: labels.map(() => requiredDaily),
        borderColor: "#d97706",
        borderWidth: 1.5,
        borderDash: [4, 4],
        pointRadius: 0,
        fill: false,
      });
    }

    postgradDailyChart = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        scales: { y: { beginAtZero: true } },
      },
    });
  }

  const dowEl = document.getElementById("postgradDowChart");
  if (dowEl) {
    const dowCtx = dowEl.getContext("2d");
    if (postgradDowChart) postgradDowChart.destroy();
    const profile = data.forecast?.dayOfWeekProfile || [];
    const bestLabel = data.forecast?.bestDayOfWeek?.label;
    postgradDowChart = new Chart(dowCtx, {
      type: "bar",
      data: {
        labels: profile.map((d) => d.label),
        datasets: [
          {
            label: "Leads TB/ngày",
            data: profile.map((d) => d.avgLeads),
            backgroundColor: profile.map((d) => (d.label === bestLabel ? "#1d4ed8" : "#93c5fd")),
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true } },
      },
    });
  }
}

function renderMediaCharts(data) {
  const el = document.getElementById("mediaDailyChart");
  if (!el) return;
  const ctx = el.getContext("2d");
  if (mediaDailyChart) mediaDailyChart.destroy();

  mediaDailyChart = new Chart(ctx, {
    type: "line",
    data: {
      labels: (data.series?.daily || []).map((d) => d.date),
      datasets: [
        { label: "Impressions", data: (data.series?.daily || []).map((d) => d.impressions), borderColor: "#2563eb", backgroundColor: "rgba(37,99,235,0.15)", fill: true, tension: 0.25 },
        { label: "Engaged Users", data: (data.series?.daily || []).map((d) => d.engagedUsers), borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,0.12)", fill: true, tension: 0.25 },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderUndergrad(data) {
  setText("kpiTotal", data.summary.totalLeads);
  setText("kpiToday", data.summary.leadsToday);
  setText("kpiYesterday", data.summary.leadsYesterday);
  setText("kpiWeek", data.summary.leadsThisWeek);
  setText("kpiMonth", data.summary.leadsThisMonth);
  setText("kpiDelta", data.summary.deltaTodayVsYesterday);

  renderUndergradCharts(data);
  renderTable("todayOwnerTable", data.breakdown?.todayFocus?.byOwner || []);
  renderTable("todayMajorTable", data.breakdown?.todayFocus?.byMajor || []);
  renderTable("todayStatusTable", data.breakdown?.todayFocus?.byStatus || [], { highlightNames: ["Chưa liên hệ"] });
  renderTable("statusTable", data.breakdown?.byStatus || [], { highlightNames: ["Chưa liên hệ"] });
  renderTable("ownerTable", data.breakdown?.byOwner || []);
  renderOwnerPerformance("ownerPerfTable", data.breakdown?.ownerPerformance || []);
  renderTable("majorTable", data.breakdown?.byMajor || []);
  renderTable("methodTable", data.breakdown?.byAdmissionMethodExcludingLoan || []);
  renderTable("crmSourceTable", data.sources?.crmBySourceSheet || []);
  renderTable("loanIntlMajorTable", data.breakdown?.loanNguyenInternational?.byMajor || []);
  renderTable("loanIntlStatusTable", data.breakdown?.loanNguyenInternational?.byStatus || [], { highlightNames: ["Chưa liên hệ"] });
  setText("loanIntlSummary", `Tổng leads: ${data.breakdown?.loanNguyenInternational?.totalLeads || 0} | Tỷ trọng toàn bộ: ${data.breakdown?.loanNguyenInternational?.shareOfAllLeads || 0}%`);
}

function renderPostgradAlerts(alerts) {
  const el = document.getElementById("pgAlertsList");
  if (!el) return;
  if (!alerts || alerts.length === 0) {
    el.innerHTML = `<div class="empty-state">Chưa có cảnh báo bất thường.</div>`;
    return;
  }
  el.innerHTML = alerts
    .map(
      (a) => `
      <div class="alert-item severity-${escapeHtml(a.severity || "info")}">
        <strong>${escapeHtml(a.title)}</strong>
        <p>${escapeHtml(a.detail)}</p>
      </div>
    `
    )
    .join("");
}

function renderPostgradRecommendations(recs) {
  const el = document.getElementById("pgRecommendationsList");
  if (!el) return;
  if (!recs || recs.length === 0) {
    el.innerHTML = `<div class="empty-state">Chưa có khuyến nghị bổ sung.</div>`;
    return;
  }
  el.innerHTML = recs
    .map(
      (r) => `
      <div class="rec-item">
        <div class="rec-head">
          <span class="rec-priority ${escapeHtml(r.priority)}">${escapeHtml(r.priority)}</span>
          <span class="rec-cat">${escapeHtml(r.category)}</span>
        </div>
        <strong>${escapeHtml(r.title)}</strong>
        <p>${escapeHtml(r.rationale)}</p>
        <div class="rec-impact">Tác động: ${escapeHtml(r.impact)}</div>
      </div>
    `
    )
    .join("");
}

function renderPostgradScoring(scoring) {
  const barEl = document.getElementById("pgScoringBar");
  const tableEl = document.getElementById("pgScoringTable");
  const tiers = scoring?.tiers || [];
  if (barEl) {
    barEl.innerHTML = tiers
      .map((t) => `<div class="scoring-seg tier-${escapeHtml(t.tier)}" style="width:${t.pct}%" title="${escapeHtml(t.tier)}: ${t.count} (${t.pct}%)"></div>`)
      .join("");
  }
  if (tableEl) {
    tableEl.innerHTML = `
      <table>
        <thead><tr><th>Phân tầng</th><th>Số lượng</th><th>Tỷ trọng</th><th>Ý nghĩa hành động</th></tr></thead>
        <tbody>
          ${tiers
            .map(
              (t) => `
            <tr>
              <td><span class="tier-pill tier-${escapeHtml(t.tier)}">${escapeHtml(t.tier)}</span></td>
              <td><strong>${t.count}</strong></td>
              <td>${t.pct}%</td>
              <td>${escapeHtml(t.desc)}</td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `;
  }
}

function renderPostgradMajorForecast(rows) {
  const el = document.getElementById("pgMajorForecastTable");
  if (!el) return;
  if (!rows || rows.length === 0) {
    el.innerHTML = `<div class="empty-state">Chưa có dữ liệu ngành Thạc sĩ.</div>`;
    return;
  }
  const statusMap = {
    rising: { label: "Đang tăng nóng", cls: "badge-positive" },
    stable: { label: "Ổn định", cls: "badge-neutral" },
    cooling: { label: "Giảm nhiệt", cls: "badge-warning" },
  };
  el.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Ngành Sau đại học</th>
          <th>Tổng</th>
          <th>7 ngày</th>
          <th>Đà tăng (WoW)</th>
          <th>Dự báo 14 ngày</th>
          <th>Tỷ lệ Hot</th>
          <th>Có chứng chỉ</th>
          <th>Tín hiệu</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((r) => {
            const st = statusMap[r.status] || statusMap.stable;
            const sign = r.momentumPct > 0 ? "+" : "";
            return `
            <tr>
              <td><strong>${escapeHtml(r.name)}</strong></td>
              <td>${r.totalLeads} (${r.sharePct}%)</td>
              <td>${r.last7Days}</td>
              <td>${sign}${r.momentumPct}%</td>
              <td><strong>~${r.projectedNext14Days}</strong></td>
              <td>${r.hotRatePct}% (${r.hotLeads})</td>
              <td>${r.certReadyRatePct}%</td>
              <td><span class="badge ${st.cls}">${st.label}</span></td>
            </tr>
          `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function renderPostgradPriorityQueue(queue) {
  const el = document.getElementById("pgPriorityQueueTable");
  if (!el) return;
  const filtered = (queue || []).filter((item) => pgQueueFilter === "ALL" || item.tier === pgQueueFilter);
  if (filtered.length === 0) {
    el.innerHTML = `<div class="empty-state">Không có ứng viên nào khớp bộ lọc hiện tại.</div>`;
    return;
  }
  el.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Mức</th>
          <th>Điểm</th>
          <th>Họ và tên</th>
          <th>SĐT</th>
          <th>Ngành quan tâm</th>
          <th>Chứng chỉ</th>
          <th>Kinh nghiệm</th>
          <th>Ghi chú quyết định</th>
        </tr>
      </thead>
      <tbody>
        ${filtered
          .map(
            (l) => `
          <tr>
            <td><span class="tier-pill tier-${escapeHtml(l.tier)}">${escapeHtml(l.tier)}</span></td>
            <td><strong>${l.score}</strong></td>
            <td>${escapeHtml(l.hoVaTen)}</td>
            <td>${escapeHtml(l.sdt || "-")}</td>
            <td>${escapeHtml(l.nganhQuanTam)}</td>
            <td>${escapeHtml(l.chungChi)}</td>
            <td>${escapeHtml(l.kinhNghiem || "-")}</td>
            <td>${escapeHtml((l.reasons || []).slice(0, 2).join(" • ") || "Hồ sơ đầy đủ")}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function updatePostgradSimulator() {
  if (!lastPostgradData) return;
  const trafficSlider = document.getElementById("simTrafficSlider");
  const hotConvSlider = document.getElementById("simHotConvSlider");
  const warmConvSlider = document.getElementById("simWarmConvSlider");
  if (!trafficSlider || !hotConvSlider || !warmConvSlider) return;

  const trafficPct = Number(trafficSlider.value || 0);
  const hotConvPct = Number(hotConvSlider.value || 25);
  const warmConvPct = Number(warmConvSlider.value || 10);

  setText("simTrafficVal", `${trafficPct >= 0 ? "+" : ""}${trafficPct}%`);
  setText("simHotConvVal", `${hotConvPct}%`);
  setText("simWarmConvVal", `${warmConvPct}%`);

  const eom = lastPostgradData.forecast?.endOfMonth || {};
  const pacing = lastPostgradData.forecast?.pacing || {};
  const summary = lastPostgradData.summary || {};

  const actualSoFar = eom.actualSoFar || 0;
  const baseRemaining = eom.projectedRemaining || 0;
  const baseTotal = eom.projectedTotal || 0;
  const simRemaining = Math.max(0, Math.round(baseRemaining * (1 + trafficPct / 100)));
  const simTotalLeads = actualSoFar + simRemaining;
  const deltaLeads = simTotalLeads - baseTotal;

  const target = pacing.monthlyTarget || 1;
  const attainment = Math.round((simTotalLeads / target) * 1000) / 10;

  const totalHistorical = Math.max(1, summary.totalLeads || 1);
  const hotShare = (summary.qualifiedHotCount || 0) / totalHistorical;
  const warmShare = (summary.qualifiedWarmCount || 0) / totalHistorical;

  const simHotLeads = Math.round(simTotalLeads * hotShare);
  const simWarmLeads = Math.round(simTotalLeads * warmShare);
  const appsFromHot = simHotLeads * (hotConvPct / 100);
  const appsFromWarm = simWarmLeads * (warmConvPct / 100);
  const totalApps = Math.round(appsFromHot + appsFromWarm);

  setText("simProjectedLeads", simTotalLeads);
  setText("simDeltaLeads", `${deltaLeads >= 0 ? "+" : ""}${deltaLeads} vs kịch bản gốc (${baseTotal})`);
  setText("simAttainment", `${attainment}%`);
  setText("simTargetGap", `Mục tiêu: ${target} (${simTotalLeads >= target ? "Đạt" : `Thiếu ${target - simTotalLeads}`})`);
  setText("simProjectedApps", totalApps);
  setText("simAppsBreakdown", `~${Math.round(appsFromHot)} từ Hot + ~${Math.round(appsFromWarm)} từ Warm`);
}

function renderPostgrad(data) {
  lastPostgradData = data;
  const summary = data.summary || {};
  const forecast = data.forecast || {};
  const pacing = forecast.pacing || {};
  const eom = forecast.endOfMonth || {};
  const decision = data.decision || {};

  setText("pgTotal", summary.totalLeads || 0);
  setText(
    "pgContactSub",
    `SĐT: ${summary.withPhone || 0} (${summary.contactableRate || 0}% liên hệ được) | Trùng: ${summary.duplicateRate || 0}%`
  );

  setText("pgToday", `${summary.todayLeads || 0} / ${summary.leadsLast7Days || 0}`);
  const wowSign = (summary.wowGrowthPct || 0) > 0 ? "+" : "";
  setText("pgWowSub", `7 ngày gần nhất: ${wowSign}${summary.wowGrowthPct || 0}% so với tuần trước`);

  const horizonKey = pgHorizonDays === 7 ? "next7Days" : pgHorizonDays === 30 ? "next30Days" : "next14Days";
  const horizonObj = forecast[horizonKey] || forecast.next14Days || { expected: 0, lower: 0, upper: 0 };
  setText("pgForecastLabel", `Dự báo ${pgHorizonDays} ngày tới`);
  setText("pgForecastHorizon", horizonObj.expected || 0);
  setText("pgForecastRange", `Khoảng tin cậy: ${horizonObj.lower || 0} – ${horizonObj.upper || 0} leads`);

  setText("pgEomProjected", eom.projectedTotal || 0);
  setText("pgEomSub", `Đã có ${eom.actualSoFar || 0} + Dự kiến ${eom.projectedRemaining || 0} (${eom.remainingDays || 0} ngày còn lại)`);

  setText("pgPacingPct", `${pacing.attainmentPct || 0}%`);
  const pacingCard = document.getElementById("pgPacingCard");
  if (pacingCard) {
    pacingCard.classList.remove("kpi-status-on_track", "kpi-status-at_risk", "kpi-status-off_track");
    if (pacing.status) pacingCard.classList.add(`kpi-status-${pacing.status}`);
  }
  setText(
    "pgPacingSub",
    `Mục tiêu ${pacing.monthlyTarget || 0} | Cần ${pacing.requiredDailyRate || 0}/ngày (hiện ${pacing.currentDailyRate || 0})`
  );

  setText("pgHotCount", summary.qualifiedHotCount || 0);
  setText("pgHotSub", `${summary.hotRate || 0}% tổng leads | Warm: ${summary.qualifiedWarmCount || 0}`);

  const targetInput = document.getElementById("pgTargetInput");
  if (targetInput && !targetInput.value && pacing.monthlyTarget) {
    targetInput.placeholder = String(pacing.monthlyTarget);
  }
  setText(
    "pgTargetHint",
    pacing.isAutoTarget
      ? `Chỉ tiêu gợi ý tự động: ${pacing.monthlyTarget} leads/tháng (+15% tốc độ hiện tại)`
      : `Đang áp dụng chỉ tiêu tùy chỉnh: ${pacing.monthlyTarget} leads/tháng`
  );

  const trendBadge = document.getElementById("pgTrendBadge");
  if (trendBadge) {
    const dir = forecast.trendDirection || "flat";
    trendBadge.className = `badge ${dir === "up" ? "badge-positive" : dir === "down" ? "badge-critical" : "badge-info"}`;
    trendBadge.textContent =
      dir === "up"
        ? `Xu hướng: Tăng (+${forecast.wowGrowthPct || 0}% WoW)`
        : dir === "down"
          ? `Xu hướng: Giảm (${forecast.wowGrowthPct || 0}% WoW)`
          : "Xu hướng: Ổn định";
  }

  const dowBadge = document.getElementById("pgDowBestBadge");
  if (dowBadge && forecast.bestDayOfWeek) {
    dowBadge.textContent = `Cao điểm: ${forecast.bestDayOfWeek.label} (${forecast.bestDayOfWeek.avgLeads}/ngày)`;
  }

  renderPostgradAlerts(decision.alerts || []);
  renderPostgradRecommendations(decision.recommendations || []);
  renderPostgradCharts(data);
  renderPostgradScoring(decision.leadScoring || {});
  renderPostgradMajorForecast(forecast.byMasterMajor || []);
  renderPostgradPriorityQueue(decision.leadScoring?.priorityQueue || []);
  updatePostgradSimulator();

  renderTable("pgTodayMajorTable", data.breakdown?.todayFocus?.byMasterMajor || []);
  renderTable("pgSourceTable", data.breakdown?.bySource || []);
  renderTable("pgFitMatrixTable", decision.bachelorToMasterFit || []);
  renderTable("pgExperienceTable", decision.byExperience || []);
  renderTable("pgBachelorMajorTable", data.breakdown?.byBachelorMajor || []);
  renderTable("pgCertificateTable", data.breakdown?.byCertificate || []);
}

function renderTokenInfo(containerId, tokenInfo = {}) {
  const rows = [
    { name: "App", leads: `${tokenInfo.appName || "-"} (${tokenInfo.appId || "-"})` },
    { name: "Page ID", leads: tokenInfo.pageId || "-" },
    { name: "User", leads: `${tokenInfo.userName || "-"} (${tokenInfo.userId || "-"})` },
    { name: "Token hết hạn", leads: tokenInfo.tokenExpiresAt ? new Date(tokenInfo.tokenExpiresAt).toLocaleString("vi-VN") : "-" },
    { name: "Data access hết hạn", leads: tokenInfo.dataAccessExpiresAt ? new Date(tokenInfo.dataAccessExpiresAt).toLocaleString("vi-VN") : "-" },
    { name: "Phạm vi quyền", leads: (tokenInfo.scopes || []).join(", ") || "-" },
  ];
  renderTable(containerId, rows);
}

function renderMedia(data) {
  setText("mdPageName", data.summary?.pageName || "-");
  setText("mdFans", data.summary?.fanCount || 0);
  setText("mdFollowers", data.summary?.followersCount || 0);
  setText("mdAdAccounts", data.summary?.adAccountsCount || 0);
  setText("mdImpressions", data.summary?.totalImpressions || 0);
  setText("mdEngaged", data.summary?.totalEngaged || 0);
  setText("mdPostEngagement", data.summary?.totalPostEngagement || 0);
  setText("mdAvgEr", data.summary?.avgEngagementRate || 0);
  renderMediaCharts(data);
  renderTable("mdAdAccountTable", data.breakdown?.adAccounts || []);
  renderTokenInfo("mdTokenInfoTable", data.tokenInfo || {});
  renderTable("mdTopPostsTable", (data.breakdown?.topPosts || []).map((p) => ({ name: p.name, leads: p.leads })));

  const noticeRows = [];
  const expiresAt = data.tokenInfo?.tokenExpiresAt ? new Date(data.tokenInfo.tokenExpiresAt) : null;
  if (expiresAt) {
    const hoursLeft = Math.floor((expiresAt.getTime() - Date.now()) / (1000 * 60 * 60));
    noticeRows.push({ name: "Token còn hạn", leads: `${hoursLeft} giờ` });
    if (hoursLeft <= 24) {
      noticeRows.push({ name: "Cảnh báo", leads: "Token sắp hết hạn, cần gia hạn để tránh mất dữ liệu." });
    }
  }
  if ((data.summary?.totalImpressions || 0) === 0) {
    noticeRows.push({ name: "Insights fanpage", leads: "Đang không trả dữ liệu impressions/engagement." });
  }
  if ((data.summary?.adAccountsCount || 0) === 0) {
    noticeRows.push({ name: "Ad Account", leads: "Token hiện tại không đọc được me/adaccounts (cần User/System token có ads_read)." });
  }
  if ((data.summary?.postsCount || 0) === 0) {
    noticeRows.push({ name: "Bài viết", leads: "Không lấy được bài viết trong khoảng 30 ngày." });
  } else if ((data.summary?.totalPostEngagement || 0) === 0) {
    noticeRows.push({ name: "Tương tác bài viết", leads: "Đọc được bài viết, nhưng chưa đọc được reactions/comments/shares. Cần Page token có pages_read_engagement theo granular page permission." });
  }
  if (noticeRows.length === 0) {
    noticeRows.push({ name: "Trạng thái", leads: "Dữ liệu Truyền thông đang hoạt động bình thường." });
  }
  renderTable("mdNoticeTable", noticeRows);
}

async function loadDashboard() {
  try {
    const params = new URLSearchParams({
      days: "30",
      program: currentProgram,
    });
    if (currentProgram === "postgrad") {
      params.set("forecastDays", String(pgHorizonDays));
      if (pgCustomTarget && pgCustomTarget > 0) {
        params.set("monthlyTarget", String(pgCustomTarget));
      }
    }
    if (isDemoMode) {
      params.set("demo", "1");
    }

    const res = await fetch(`/api/dashboard?${params.toString()}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error || "Lỗi không xác định");

    const updated = new Date(data.generatedAt).toLocaleString("vi-VN");
    const modeLabel = data.meta?.source === "demo" ? " | Chế độ Demo" : "";
    setText("updatedAt", `Cập nhật: ${updated} | Dòng dữ liệu: ${data.meta.rowCount || "-"}${modeLabel}`);

    if (currentProgram === "postgrad") renderPostgrad(data);
    else if (currentProgram === "media") renderMedia(data);
    else renderUndergrad(data);
  } catch (err) {
    setText("updatedAt", `Lỗi tải dashboard: ${err.message}`);
    setText("loanIntlSummary", "Không tải được dữ liệu.");
  }
}

function applyProgramView(program) {
  currentProgram = program;
  document.querySelectorAll(".program-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.program === currentProgram);
  });
  document.getElementById("undergradView").classList.toggle("hidden", currentProgram !== "undergrad");
  document.getElementById("postgradView").classList.toggle("hidden", currentProgram !== "postgrad");
  document.getElementById("mediaView").classList.toggle("hidden", currentProgram !== "media");
}

document.getElementById("refreshBtn").addEventListener("click", loadDashboard);

document.querySelectorAll(".program-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    applyProgramView(btn.dataset.program);
    loadDashboard();
  });
});

const pgHorizonSelect = document.getElementById("pgHorizonSelect");
if (pgHorizonSelect) {
  pgHorizonSelect.addEventListener("change", () => {
    pgHorizonDays = Number(pgHorizonSelect.value || 14);
    loadDashboard();
  });
}

const pgTargetInput = document.getElementById("pgTargetInput");
if (pgTargetInput && pgCustomTarget) {
  pgTargetInput.value = String(pgCustomTarget);
}

const pgApplyTargetBtn = document.getElementById("pgApplyTargetBtn");
if (pgApplyTargetBtn && pgTargetInput) {
  pgApplyTargetBtn.addEventListener("click", () => {
    const val = Number(pgTargetInput.value || 0);
    if (val > 0) {
      pgCustomTarget = Math.round(val);
      localStorage.setItem("pgMonthlyTarget", String(pgCustomTarget));
    } else {
      pgCustomTarget = null;
      localStorage.removeItem("pgMonthlyTarget");
    }
    loadDashboard();
  });
}

["simTrafficSlider", "simHotConvSlider", "simWarmConvSlider"].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener("input", updatePostgradSimulator);
});

document.querySelectorAll(".queue-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    pgQueueFilter = btn.dataset.tier || "ALL";
    document.querySelectorAll(".queue-filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
    if (lastPostgradData) {
      renderPostgradPriorityQueue(lastPostgradData.decision?.leadScoring?.priorityQueue || []);
    }
  });
});

applyProgramView(currentProgram);
loadDashboard();
setInterval(loadDashboard, 60000);
