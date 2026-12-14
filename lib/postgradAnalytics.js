const DOW_LABELS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function pct(part, total) {
  if (!total || total <= 0) return 0;
  return round1((part / total) * 100);
}

function parseExperienceBucket(rawExp, foldText) {
  const raw = String(rawExp || "").trim();
  const key = foldText(raw);
  if (!key || key === "khac" || key === "khong" || key === "chua" || key === "-") {
    return { bucket: "Chưa rõ", years: null };
  }

  if (key.includes("sinh vien") || key.includes("moi tot nghiep") || key.includes("chua di lam") || key.includes("fresher")) {
    return { bucket: "Mới tốt nghiệp / < 1 năm", years: 0.5 };
  }

  const rangeMatch = key.match(/(\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?)/);
  if (rangeMatch) {
    const avg = (Number(rangeMatch[1].replace(",", ".")) + Number(rangeMatch[2].replace(",", "."))) / 2;
    if (avg < 1) return { bucket: "Mới tốt nghiệp / < 1 năm", years: avg };
    if (avg <= 3) return { bucket: "1 - 3 năm", years: avg };
    if (avg <= 5) return { bucket: "3 - 5 năm", years: avg };
    return { bucket: "Trên 5 năm", years: avg };
  }

  const numMatch = key.match(/(\d+(?:[.,]\d+)?)/);
  if (numMatch) {
    const num = Number(numMatch[1].replace(",", "."));
    const isMonths = key.includes("thang");
    const years = isMonths ? num / 12 : num;
    if (years < 1) return { bucket: "Mới tốt nghiệp / < 1 năm", years };
    if (years <= 3) return { bucket: "1 - 3 năm", years };
    if (years <= 5) return { bucket: "3 - 5 năm", years };
    return { bucket: "Trên 5 năm", years };
  }

  if (key.includes("quan ly") || key.includes("truong phong") || key.includes("giam doc") || key.includes("manager")) {
    return { bucket: "Trên 5 năm", years: 5 };
  }

  return { bucket: "Đã đi làm (chưa rõ năm)", years: 1.5 };
}

function scorePostgradLead({ hasPhone, hasEmail, cert, expInfo, master, bachelor }) {
  let score = 0;
  const reasons = [];

  if (hasPhone) {
    score += 25;
  } else {
    reasons.push("Thiếu SĐT");
  }

  if (hasEmail) {
    score += 10;
  }

  if (cert === "IELTS" || cert === "C1" || cert === "B2") {
    score += 30;
    reasons.push(`Có ${cert} (đủ chuẩn đầu vào)`);
  } else if (cert === "TOEIC" || cert === "B1") {
    score += 15;
    reasons.push(`Có ${cert} (tiệm cận chuẩn)`);
  } else {
    reasons.push("Chưa có chứng chỉ ngoại ngữ");
  }

  if (expInfo.years !== null) {
    if (expInfo.years >= 2) {
      score += 15;
      reasons.push(`Kinh nghiệm ${expInfo.bucket}`);
    } else {
      score += 8;
    }
  }

  if (master && master !== "Khác") {
    score += 10;
  } else {
    reasons.push("Chưa rõ ngành Thạc sĩ");
  }

  if (bachelor && bachelor !== "Khác") {
    score += 10;
  }

  score = clamp(Math.round(score), 0, 100);

  let tier = "Cold";
  if (score >= 75 && hasPhone) tier = "Hot";
  else if (score >= 50 && (hasPhone || hasEmail)) tier = "Warm";

  return { score, tier, reasons };
}

function getDaysInMonthFromKey(dateKey) {
  const [y, m] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function getDayOfWeekFromKey(dateKey, dateFromKeyUtc) {
  return dateFromKeyUtc(dateKey).getUTCDay();
}

function computeWeightedSlope(values) {
  const n = values.length;
  if (n < 4) return 0;
  let sumW = 0;
  let sumWX = 0;
  let sumWY = 0;
  let sumWXX = 0;
  let sumWXY = 0;
  for (let i = 0; i < n; i += 1) {
    const w = 0.5 + (i / Math.max(1, n - 1));
    sumW += w;
    sumWX += w * i;
    sumWY += w * values[i];
    sumWXX += w * i * i;
    sumWXY += w * i * values[i];
  }
  const denom = sumW * sumWXX - sumWX * sumWX;
  if (Math.abs(denom) < 1e-9) return 0;
  return (sumW * sumWXY - sumWX * sumWY) / denom;
}

function buildDailyForecast({
  byDate,
  todayKey,
  forecastDays,
  addDaysToKey,
  dateFromKeyUtc,
}) {
  const historyWindow = 56;
  const history = [];
  for (let i = historyWindow; i >= 1; i -= 1) {
    const key = addDaysToKey(todayKey, -i);
    history.push({
      date: key,
      leads: byDate.get(key) || 0,
      dow: getDayOfWeekFromKey(key, dateFromKeyUtc),
    });
  }

  const activeDays = history.filter((d) => d.leads > 0).length;
  const last7 = history.slice(-7);
  const last14 = history.slice(-14);
  const last28 = history.slice(-28);

  const avg7 = last7.reduce((s, d) => s + d.leads, 0) / 7;
  const avg14 = last14.reduce((s, d) => s + d.leads, 0) / 14;
  const avg28 = last28.reduce((s, d) => s + d.leads, 0) / 28;

  // Baseline daily level blends recent velocity with medium-term stability
  const baseLevel = activeDays === 0 ? 0 : (avg7 * 0.5 + avg14 * 0.3 + avg28 * 0.2);

  // Day-of-week seasonality indices with shrinkage toward 1.0 to avoid overfitting small samples
  const dowTotals = Array(7).fill(0);
  const dowCounts = Array(7).fill(0);
  for (const item of history) {
    dowTotals[item.dow] += item.leads;
    dowCounts[item.dow] += 1;
  }
  const overallAvg = history.reduce((s, d) => s + d.leads, 0) / history.length;
  const dowIndices = dowTotals.map((total, dow) => {
    const rawMean = dowCounts[dow] > 0 ? total / dowCounts[dow] : overallAvg;
    if (overallAvg <= 0.05) return 1;
    const rawIndex = rawMean / overallAvg;
    // Shrink 35% toward 1.0 and clamp to reasonable bounds
    return clamp(rawIndex * 0.65 + 0.35, 0.55, 1.55);
  });

  // Damped linear trend on trailing 28 days
  const rawSlope = computeWeightedSlope(last28.map((d) => d.leads));
  const maxDailyDrift = Math.max(0.15, baseLevel * 0.04);
  const dampedSlope = clamp(rawSlope * 0.45, -maxDailyDrift, maxDailyDrift);

  // Estimate residual standard deviation over trailing 28 days
  let sqErrSum = 0;
  for (let i = 0; i < last28.length; i += 1) {
    const d = last28[i];
    const fitted = Math.max(0, baseLevel * dowIndices[d.dow]);
    sqErrSum += (d.leads - fitted) ** 2;
  }
  const residualStd = Math.sqrt(sqErrSum / Math.max(1, last28.length - 1));
  const effectiveStd = Math.max(residualStd, Math.sqrt(Math.max(baseLevel, 0.5)));

  const horizon = Math.max(30, forecastDays);
  const fullForecast = [];
  for (let step = 1; step <= horizon; step += 1) {
    const key = addDaysToKey(todayKey, step);
    const dow = getDayOfWeekFromKey(key, dateFromKeyUtc);
    const trendDecay = Math.pow(0.94, step - 1);
    const level = Math.max(0, baseLevel + dampedSlope * step * trendDecay);
    const predictedRaw = Math.max(0, level * dowIndices[dow]);
    // Uncertainty grows mildly with sqrt(step)
    const bandWidth = 1.28 * effectiveStd * Math.sqrt(1 + step * 0.05);
    const lowerRaw = Math.max(0, predictedRaw - bandWidth);
    const upperRaw = predictedRaw + bandWidth;

    fullForecast.push({
      date: key,
      dayOfWeek: DOW_LABELS[dow],
      predicted: round1(predictedRaw),
      lower: round1(lowerRaw),
      upper: round1(upperRaw),
    });
  }

  const sumHorizon = (n) => {
    const slice = fullForecast.slice(0, n);
    const expected = Math.round(slice.reduce((s, d) => s + d.predicted, 0));
    const spread = Math.round(
      1.28 * effectiveStd * Math.sqrt(n) * (1 + n / 60)
    );
    return {
      expected,
      lower: Math.max(0, expected - spread),
      upper: expected + spread,
    };
  };

  // End-of-month projection
  const monthPrefix = todayKey.slice(0, 7);
  const dayOfMonth = Number(todayKey.slice(8, 10));
  const daysInMonth = getDaysInMonthFromKey(todayKey);
  const remainingDays = Math.max(0, daysInMonth - dayOfMonth);

  let actualThisMonth = 0;
  for (const [k, v] of byDate.entries()) {
    if (k.startsWith(monthPrefix) && k <= todayKey) actualThisMonth += v;
  }

  const remainingForecast = fullForecast.slice(0, remainingDays);
  const projectedRemaining = Math.round(remainingForecast.reduce((s, d) => s + d.predicted, 0));
  const remainingSpread = remainingDays > 0
    ? Math.round(1.28 * effectiveStd * Math.sqrt(remainingDays) * (1 + remainingDays / 60))
    : 0;

  const dayOfWeekProfile = [1, 2, 3, 4, 5, 6, 0].map((dow) => ({
    dow,
    label: DOW_LABELS[dow],
    avgLeads: round2(dowCounts[dow] > 0 ? dowTotals[dow] / dowCounts[dow] : 0),
    seasonalityIndex: round2(dowIndices[dow]),
  }));

  const sortedDow = [...dayOfWeekProfile].sort((a, b) => b.avgLeads - a.avgLeads);

  return {
    daily: fullForecast.slice(0, forecastDays),
    next7Days: sumHorizon(7),
    next14Days: sumHorizon(14),
    next30Days: sumHorizon(30),
    endOfMonth: {
      month: monthPrefix,
      dayOfMonth,
      daysInMonth,
      remainingDays,
      actualSoFar: actualThisMonth,
      projectedRemaining,
      projectedTotal: actualThisMonth + projectedRemaining,
      lowerTotal: actualThisMonth + Math.max(0, projectedRemaining - remainingSpread),
      upperTotal: actualThisMonth + projectedRemaining + remainingSpread,
    },
    baselineDailyRate: round2(baseLevel),
    dailySlope: round2(dampedSlope),
    residualStd: round2(effectiveStd),
    dayOfWeekProfile,
    bestDayOfWeek: sortedDow[0] || null,
    weakestDayOfWeek: sortedDow[sortedDow.length - 1] || null,
    dowIndices,
  };
}

export function buildPostgradDecisionData({
  rows,
  sourceBreakdown,
  days = 30,
  forecastDays = 14,
  monthlyTargetOverride = null,
  helpers,
}) {
  const {
    getZonedDateKey,
    addDaysToKey,
    dateFromKeyUtc,
    parseDateDMY,
    pickField,
    foldText,
    normEmail,
    normPhone,
    normalizePostgradBachelorMajor,
    normalizePostgradCertificate,
    normalizePostgradMajor,
  } = helpers;

  const now = new Date();
  const todayKey = getZonedDateKey(now);
  const yesterdayKey = addDaysToKey(todayKey, -1);
  const last7Start = addDaysToKey(todayKey, -6);
  const prev7Start = addDaysToKey(todayKey, -13);
  const prev7End = addDaysToKey(todayKey, -7);
  const last14Start = addDaysToKey(todayKey, -13);
  const prev14Start = addDaysToKey(todayKey, -27);
  const prev14End = addDaysToKey(todayKey, -14);
  const monthPrefix = todayKey.slice(0, 7);

  const byDate = new Map();
  const byMasterMajor = new Map();
  const byBachelorMajor = new Map();
  const byCertificate = new Map();
  const byExperience = new Map();
  const todayByMasterMajor = new Map();
  const firstSeenByMasterMajor = new Map();
  const bachelorToMasterMap = new Map();
  const majorStats = new Map();

  const seenPhones = new Set();
  const seenEmails = new Set();

  let withPhone = 0;
  let withEmail = 0;
  let contactableLeads = 0;
  let fullContactLeads = 0;
  let duplicateLeads = 0;
  let todayLeads = 0;
  let yesterdayLeads = 0;
  let leadsLast7Days = 0;
  let leadsPrev7Days = 0;
  let leadsThisMonth = 0;
  let hotCount = 0;
  let warmCount = 0;
  let coldCount = 0;
  let latestDate = null;

  const recentLeads = [];
  const scoredLeads = [];

  function ensureMajorStat(name) {
    if (!majorStats.has(name)) {
      majorStats.set(name, {
        name,
        totalLeads: 0,
        last7Days: 0,
        prev7Days: 0,
        last14Days: 0,
        prev14Days: 0,
        hotLeads: 0,
        certReadyLeads: 0,
        withPhoneLeads: 0,
      });
    }
    return majorStats.get(name);
  }

  for (const row of rows) {
    const createdRaw = pickField(row, ["time", "created_time"]);
    const created = parseDateDMY(createdRaw);
    const email = pickField(row, ["email"]);
    const phone = pickField(row, ["sdt", "so dien thoai"]);
    const hoVaTen = pickField(row, ["ho va ten", "ten"]);
    const bachelor = normalizePostgradBachelorMajor(pickField(row, ["nganh tot nghiep dh"], "Khac"));
    const cert = normalizePostgradCertificate(pickField(row, ["chung chi"], "Khac"));
    const expRaw = pickField(row, ["kinh nghiem"], "");
    const expInfo = parseExperienceBucket(expRaw, foldText);
    const master = normalizePostgradMajor(pickField(row, ["nganh hoc thac si quan tam"], "Khac"));

    const cleanPhone = normPhone(phone);
    const cleanEmail = normEmail(email);
    const hasPhone = cleanPhone.length >= 8;
    const hasEmail = cleanEmail.includes("@");

    if (hasEmail) withEmail += 1;
    if (hasPhone) withPhone += 1;
    if (hasPhone || hasEmail) contactableLeads += 1;
    if (hasPhone && hasEmail) fullContactLeads += 1;

    const isDup = (hasPhone && seenPhones.has(cleanPhone)) || (hasEmail && seenEmails.has(cleanEmail));
    if (isDup) duplicateLeads += 1;
    if (hasPhone) seenPhones.add(cleanPhone);
    if (hasEmail) seenEmails.add(cleanEmail);

    byMasterMajor.set(master, (byMasterMajor.get(master) || 0) + 1);
    byBachelorMajor.set(bachelor, (byBachelorMajor.get(bachelor) || 0) + 1);
    byCertificate.set(cert, (byCertificate.get(cert) || 0) + 1);
    byExperience.set(expInfo.bucket, (byExperience.get(expInfo.bucket) || 0) + 1);

    if (bachelor !== "Khác" && master !== "Khác") {
      const pairKey = `${bachelor} → ${master}`;
      bachelorToMasterMap.set(pairKey, (bachelorToMasterMap.get(pairKey) || 0) + 1);
    }

    const scoring = scorePostgradLead({ hasPhone, hasEmail, cert, expInfo, master, bachelor });
    if (scoring.tier === "Hot") hotCount += 1;
    else if (scoring.tier === "Warm") warmCount += 1;
    else coldCount += 1;

    const mStat = ensureMajorStat(master);
    mStat.totalLeads += 1;
    if (scoring.tier === "Hot") mStat.hotLeads += 1;
    if (cert !== "Khác") mStat.certReadyLeads += 1;
    if (hasPhone) mStat.withPhoneLeads += 1;

    let dateKey = null;
    if (created) {
      dateKey = getZonedDateKey(created);
      if (dateKey) {
        byDate.set(dateKey, (byDate.get(dateKey) || 0) + 1);
        if (dateKey === todayKey) {
          todayLeads += 1;
          todayByMasterMajor.set(master, (todayByMasterMajor.get(master) || 0) + 1);
        }
        if (dateKey === yesterdayKey) yesterdayLeads += 1;
        if (dateKey >= last7Start && dateKey <= todayKey) {
          leadsLast7Days += 1;
          mStat.last7Days += 1;
        }
        if (dateKey >= prev7Start && dateKey <= prev7End) {
          leadsPrev7Days += 1;
          mStat.prev7Days += 1;
        }
        if (dateKey >= last14Start && dateKey <= todayKey) mStat.last14Days += 1;
        if (dateKey >= prev14Start && dateKey <= prev14End) mStat.prev14Days += 1;
        if (dateKey.startsWith(monthPrefix) && dateKey <= todayKey) leadsThisMonth += 1;

        const firstSeen = firstSeenByMasterMajor.get(master);
        if (!firstSeen || dateKey < firstSeen) firstSeenByMasterMajor.set(master, dateKey);
        if (!latestDate || created > latestDate) latestDate = created;
      }
    }

    const leadItem = {
      time: createdRaw || "",
      dateKey: dateKey || "",
      createdMs: created ? created.getTime() : 0,
      hoVaTen: hoVaTen || "(Chưa rõ tên)",
      email: email || "",
      sdt: phone || "",
      nganhTotNghiepDh: bachelor || "",
      chungChi: cert || "",
      kinhNghiem: expRaw || expInfo.bucket,
      nganhQuanTam: master || "",
      score: scoring.score,
      tier: scoring.tier,
      reasons: scoring.reasons,
      isDuplicate: isDup,
    };

    recentLeads.push(leadItem);
    if (!isDup && (scoring.tier === "Hot" || scoring.tier === "Warm")) {
      scoredLeads.push(leadItem);
    }
  }

  const dailySeries = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const key = addDaysToKey(todayKey, -i);
    dailySeries.push({ date: key, leads: byDate.get(key) || 0 });
  }

  const forecastCore = buildDailyForecast({
    byDate,
    todayKey,
    forecastDays,
    addDaysToKey,
    dateFromKeyUtc,
  });

  const wowGrowthPct = leadsPrev7Days > 0
    ? round1(((leadsLast7Days - leadsPrev7Days) / leadsPrev7Days) * 100)
    : leadsLast7Days > 0 ? 100 : 0;

  const trendDirection =
    wowGrowthPct >= 8 || forecastCore.dailySlope >= 0.12
      ? "up"
      : wowGrowthPct <= -8 || forecastCore.dailySlope <= -0.12
        ? "down"
        : "flat";

  // Monthly target pacing
  const envTarget = Number(process.env.POSTGRAD_MONTHLY_TARGET || 0);
  const customTarget = Number(monthlyTargetOverride || 0);
  const explicitTarget = customTarget > 0 ? customTarget : envTarget > 0 ? envTarget : 0;
  const autoTarget = Math.max(
    20,
    Math.ceil((forecastCore.endOfMonth.projectedTotal * 1.15) / 10) * 10
  );
  const monthlyTarget = explicitTarget > 0 ? Math.round(explicitTarget) : autoTarget;
  const isAutoTarget = explicitTarget <= 0;

  const projectedMonthEnd = forecastCore.endOfMonth.projectedTotal;
  const gapToTarget = projectedMonthEnd - monthlyTarget;
  const attainmentPct = pct(projectedMonthEnd, monthlyTarget);
  const remainingNeeded = Math.max(0, monthlyTarget - leadsThisMonth);
  const requiredDailyRate = forecastCore.endOfMonth.remainingDays > 0
    ? round2(remainingNeeded / forecastCore.endOfMonth.remainingDays)
    : 0;

  let pacingStatus = "on_track";
  if (attainmentPct < 85) pacingStatus = "off_track";
  else if (attainmentPct < 98) pacingStatus = "at_risk";

  // Major-level demand forecast & momentum
  const totalLast14 = Array.from(majorStats.values()).reduce((s, m) => s + m.last14Days, 0);
  const totalAll = Math.max(1, rows.length);
  const byMasterMajorForecast = Array.from(majorStats.values())
    .map((m) => {
      const sharePct = pct(m.totalLeads, totalAll);
      const recentShare = totalLast14 > 0 ? m.last14Days / totalLast14 : m.totalLeads / totalAll;
      const momentumPct = m.prev7Days > 0
        ? round1(((m.last7Days - m.prev7Days) / m.prev7Days) * 100)
        : m.last7Days > 0 ? 100 : 0;
      const projectedNext14Days = Math.round(forecastCore.next14Days.expected * recentShare);
      const hotRatePct = pct(m.hotLeads, m.totalLeads);
      const certReadyRatePct = pct(m.certReadyLeads, m.totalLeads);
      let status = "stable";
      if (m.last7Days >= 2 && momentumPct >= 20) status = "rising";
      else if (m.prev7Days >= 2 && momentumPct <= -20) status = "cooling";

      return {
        name: m.name,
        totalLeads: m.totalLeads,
        sharePct,
        last7Days: m.last7Days,
        prev7Days: m.prev7Days,
        momentumPct,
        projectedNext14Days,
        hotLeads: m.hotLeads,
        hotRatePct,
        certReadyRatePct,
        status,
      };
    })
    .sort((a, b) => b.totalLeads - a.totalLeads)
    .slice(0, 12);

  // Priority call queue (Hot first, then most recent)
  const priorityQueue = scoredLeads
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.createdMs - a.createdMs;
    })
    .slice(0, 15)
    .map(({ createdMs, ...rest }) => rest);

  // Anomaly check: compare today + yesterday vs expected day-of-week baseline
  const todayDow = getDayOfWeekFromKey(todayKey, dateFromKeyUtc);
  const expectedToday = round1(forecastCore.baselineDailyRate * (forecastCore.dowIndices[todayDow] || 1));

  // Executive alerts
  const alerts = [];
  if (pacingStatus === "off_track") {
    alerts.push({
      severity: "critical",
      title: "Nguy cơ hụt chỉ tiêu tháng",
      detail: `Dự báo cuối tháng đạt ${projectedMonthEnd} leads (${attainmentPct}% mục tiêu ${monthlyTarget}). Cần tăng tốc lên ${requiredDailyRate} leads/ngày trong ${forecastCore.endOfMonth.remainingDays} ngày còn lại.`,
    });
  } else if (pacingStatus === "at_risk") {
    alerts.push({
      severity: "warning",
      title: "Tiến độ sát ngưỡng mục tiêu",
      detail: `Dự báo cuối tháng đạt ${projectedMonthEnd}/${monthlyTarget} leads (${attainmentPct}%). Cần giữ nhịp tối thiểu ${requiredDailyRate} leads/ngày.`,
    });
  } else {
    alerts.push({
      severity: "positive",
      title: "Tiến độ vượt mục tiêu tháng",
      detail: `Dự báo cuối tháng đạt ${projectedMonthEnd} leads (${attainmentPct}% mục tiêu ${monthlyTarget}), dư khoảng +${Math.max(0, gapToTarget)} leads.`,
    });
  }

  if (wowGrowthPct <= -15 && leadsPrev7Days >= 5) {
    alerts.push({
      severity: "critical",
      title: `Lưu lượng 7 ngày giảm mạnh (${wowGrowthPct}%)`,
      detail: `7 ngày qua chỉ thu được ${leadsLast7Days} leads so với ${leadsPrev7Days} leads tuần trước. Cần rà soát ngay ngân sách Ads & nội dung truyền thông.`,
    });
  } else if (wowGrowthPct >= 15 && leadsLast7Days >= 5) {
    alerts.push({
      severity: "positive",
      title: `Đà tăng trưởng 7 ngày tích cực (+${wowGrowthPct}%)`,
      detail: `7 ngày gần nhất đạt ${leadsLast7Days} leads (tuần trước: ${leadsPrev7Days}). Nên tận dụng đà để đẩy lịch tư vấn trực tiếp.`,
    });
  }

  const hotLast7 = scoredLeads.filter((l) => l.tier === "Hot" && l.dateKey >= last7Start).length;
  if (hotLast7 > 0) {
    alerts.push({
      severity: "info",
      title: `${hotLast7} ứng viên Hot mới trong 7 ngày qua`,
      detail: `Nhóm này có SĐT đầy đủ và đã có chứng chỉ ngoại ngữ / hồ sơ rõ ràng — nên ưu tiên gọi chốt nộp hồ sơ trước.`,
    });
  }

  const unknownCertCount = byCertificate.get("Khác") || 0;
  const unknownCertPct = pct(unknownCertCount, rows.length);
  if (unknownCertPct >= 45 && rows.length >= 10) {
    alerts.push({
      severity: "warning",
      title: `${unknownCertPct}% lead chưa rõ chứng chỉ ngoại ngữ`,
      detail: `Đây là rào cản phổ biến nhất ở bậc Sau đại học. Nên chuẩn bị kịch bản tư vấn lộ trình thi VSTEP/B2 hoặc lớp bổ trợ tiếng Anh đầu vào.`,
    });
  }

  const dupRate = pct(duplicateLeads, rows.length);
  const missingPhoneRate = pct(rows.length - withPhone, rows.length);
  if (dupRate >= 10 || missingPhoneRate >= 15) {
    alerts.push({
      severity: "warning",
      title: "Cảnh báo chất lượng dữ liệu đầu vào",
      detail: `Tỷ lệ trùng lặp: ${dupRate}% (${duplicateLeads} dòng) | Thiếu SĐT: ${missingPhoneRate}% (${rows.length - withPhone} dòng). Nên bật validate SĐT trên form đăng ký.`,
    });
  }

  // Actionable executive recommendations
  const recommendations = [];
  const risingMajors = byMasterMajorForecast.filter((m) => m.status === "rising" && m.name !== "Khác");
  const coolingMajors = byMasterMajorForecast.filter((m) => m.status === "cooling" && m.name !== "Khác");

  if (hotCount > 0) {
    recommendations.push({
      priority: "P1",
      category: "Chuyển đổi hồ sơ",
      title: `Ưu tiên gọi ngay danh sách ${Math.min(15, priorityQueue.length)} ứng viên Hot/Warm điểm cao`,
      rationale: `Toàn tập dữ liệu có ${hotCount} lead Hot (${pct(hotCount, rows.length)}%) đã có SĐT và lợi thế chứng chỉ/kinh nghiệm.`,
      impact: "Tăng nhanh tỷ lệ nộp hồ sơ ngay trong tuần này mà không tốn thêm chi phí Ads.",
    });
  }

  if (risingMajors.length > 0) {
    const topRising = risingMajors[0];
    recommendations.push({
      priority: "P1",
      category: "Ngân sách & Sản phẩm",
      title: `Tăng ngân sách & tổ chức webinar cho ngành ${topRising.name}`,
      rationale: `Ngành tăng +${topRising.momentumPct}% trong 7 ngày qua (${topRising.last7Days} leads, dự báo +${topRising.projectedNext14Days} leads trong 14 ngày tới, ${topRising.hotRatePct}% Hot).`,
      impact: "Khai thác đúng điểm rơi nhu cầu để kéo tổng sản lượng tháng.",
    });
  }

  if (coolingMajors.length > 0) {
    const topCooling = coolingMajors[0];
    recommendations.push({
      priority: "P2",
      category: "Cảnh báo hụt cầu",
      title: `Làm mới thông điệp tuyển sinh cho ${topCooling.name}`,
      rationale: `Lượng quan tâm giảm ${topCooling.momentumPct}% (${topCooling.last7Days} vs ${topCooling.prev7Days} tuần trước).`,
      impact: "Ngăn ngành bị hụt chỉ tiêu trước khi bước vào giai đoạn khóa sổ.",
    });
  }

  if (forecastCore.bestDayOfWeek && forecastCore.weakestDayOfWeek) {
    recommendations.push({
      priority: "P2",
      category: "Vận hành & Lịch trực",
      title: `Tập trung trực hotline vào ${forecastCore.bestDayOfWeek.label} và tối ưu chạy Ads ngày ${forecastCore.weakestDayOfWeek.label}`,
      rationale: `${forecastCore.bestDayOfWeek.label} đạt trung bình cao nhất (${forecastCore.bestDayOfWeek.avgLeads} leads/ngày), trong khi ${forecastCore.weakestDayOfWeek.label} thấp nhất (${forecastCore.weakestDayOfWeek.avgLeads} leads/ngày).`,
      impact: "Rút ngắn thời gian phản hồi lead mới và tối ưu phân bổ ngân sách theo ngày.",
    });
  }

  if (unknownCertPct >= 40) {
    recommendations.push({
      priority: "P3",
      category: "Kịch bản tư vấn",
      title: "Gắn gói tư vấn chứng chỉ B2/IELTS vào kịch bản chăm sóc SĐH",
      rationale: `${unknownCertCount}/${rows.length} leads (${unknownCertPct}%) chưa có hoặc chưa khai chứng chỉ ngoại ngữ.`,
      impact: "Chuyển hóa nhóm Warm thành hồ sơ hợp lệ thay vì bị rơi rụng do lo ngại đầu vào tiếng Anh.",
    });
  }

  const sortTop = (m, limit = 20) =>
    Array.from(m.entries())
      .map(([name, leads]) => ({ name, leads }))
      .sort((a, b) => b.leads - a.leads)
      .slice(0, limit);

  const newMajorsToday = Array.from(todayByMasterMajor.entries())
    .filter(([major]) => {
      const firstSeen = firstSeenByMasterMajor.get(major);
      return firstSeen && firstSeen === todayKey;
    })
    .map(([name, leads]) => ({ name, leads }))
    .sort((a, b) => b.leads - a.leads);

  return {
    summary: {
      totalLeads: rows.length,
      withPhone,
      withEmail,
      contactableLeads,
      contactableRate: pct(contactableLeads, rows.length),
      fullContactLeads,
      duplicateLeads,
      duplicateRate: dupRate,
      todayLeads,
      yesterdayLeads,
      leadsLast7Days,
      leadsPrev7Days,
      wowGrowthPct,
      leadsThisMonth,
      avgDaily7d: round2(leadsLast7Days / 7),
      avgDaily28d: forecastCore.baselineDailyRate,
      qualifiedHotCount: hotCount,
      qualifiedWarmCount: warmCount,
      qualifiedColdCount: coldCount,
      hotRate: pct(hotCount, rows.length),
      latestUpdate: latestDate ? latestDate.toISOString() : null,
    },
    series: {
      daily: dailySeries,
    },
    forecast: {
      horizonDays: forecastDays,
      trendDirection,
      wowGrowthPct,
      dailySlope: forecastCore.dailySlope,
      baselineDailyRate: forecastCore.baselineDailyRate,
      expectedToday,
      daily: forecastCore.daily,
      next7Days: forecastCore.next7Days,
      next14Days: forecastCore.next14Days,
      next30Days: forecastCore.next30Days,
      endOfMonth: forecastCore.endOfMonth,
      pacing: {
        monthlyTarget,
        isAutoTarget,
        actualThisMonth: leadsThisMonth,
        projectedMonthEnd,
        gapToTarget,
        attainmentPct,
        remainingDays: forecastCore.endOfMonth.remainingDays,
        requiredDailyRate,
        currentDailyRate: forecastCore.baselineDailyRate,
        status: pacingStatus,
      },
      dayOfWeekProfile: forecastCore.dayOfWeekProfile,
      bestDayOfWeek: forecastCore.bestDayOfWeek,
      weakestDayOfWeek: forecastCore.weakestDayOfWeek,
      byMasterMajor: byMasterMajorForecast,
    },
    decision: {
      alerts,
      recommendations,
      leadScoring: {
        tiers: [
          { tier: "Hot", count: hotCount, pct: pct(hotCount, rows.length), desc: "Đủ SĐT + lợi thế chứng chỉ/kinh nghiệm" },
          { tier: "Warm", count: warmCount, pct: pct(warmCount, rows.length), desc: "Có liên hệ, cần tư vấn thêm lộ trình/chứng chỉ" },
          { tier: "Cold", count: coldCount, pct: pct(coldCount, rows.length), desc: "Thiếu thông tin liên hệ hoặc chưa rõ ngành" },
        ],
        priorityQueue,
      },
      bachelorToMasterFit: sortTop(bachelorToMasterMap, 10),
      byExperience: sortTop(byExperience, 8),
    },
    breakdown: {
      bySource: sourceBreakdown,
      byMasterMajor: sortTop(byMasterMajor, 15),
      byBachelorMajor: sortTop(byBachelorMajor, 12),
      byCertificate: sortTop(byCertificate, 12),
      todayFocus: {
        byMasterMajor: sortTop(todayByMasterMajor, 12),
        newMajorsToday,
      },
    },
    recentLeads: recentLeads.slice(0, 50),
    generatedAt: new Date().toISOString(),
  };
}

export function generateDemoPostgradRows(todayKey, addDaysToKey) {
  const masters = [
    { name: "Thạc sĩ Kinh doanh quốc tế (MIB)", weight: 28, trend: 1.35 },
    { name: "Thạc sĩ Ngân hàng, Tài chính và Công nghệ tài chính (FINTECH)", weight: 20, trend: 1.45 },
    { name: "Thạc sĩ Quản trị Tài chính (MFM)", weight: 15, trend: 1.0 },
    { name: "Thạc sĩ Nghiên cứu và Tác nghiệp Marketing (MEAM)", weight: 14, trend: 1.15 },
    { name: "Thạc sĩ CNTT - Hệ thống thông minh & Đa phương tiện (SIM)", weight: 10, trend: 0.7 },
    { name: "Thạc sĩ Tin học và Kỹ thuật máy tính (MICE)", weight: 7, trend: 0.85 },
    { name: "Thạc sĩ Công nghệ kỹ thuật y sinh (MBET)", weight: 4, trend: 0.9 },
    { name: "Tiến sĩ Kinh tế và Quản lý (DEM)", weight: 2, trend: 1.0 },
  ];
  const bachelors = [
    "Quản trị kinh doanh",
    "Kinh doanh quốc tế",
    "Tài chính - Ngân hàng",
    "Marketing",
    "Công nghệ thông tin",
    "Kế toán",
    "Ngôn ngữ Anh",
    "Kinh tế quốc tế",
    "Khác",
  ];
  const certs = ["IELTS", "B2", "TOEIC", "B1", "C1", "Khác", "Khác", "Khác", "Khác"];
  const exps = ["Chưa rõ", "Mới tốt nghiệp", "1-2 năm", "2-4 năm", "4-6 năm", "Trên 5 năm", "3 năm"];
  const firstNames = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Vũ", "Đặng", "Bùi", "Đỗ", "Ngô"];
  const midNames = ["Minh", "Thị", "Quang", "Thu", "Đức", "Ngọc", "Hải", "Thanh", "Anh", "Phương"];
  const lastNames = ["Anh", "Hùng", "Linh", "Trang", "Nam", "Hương", "Tuấn", "Mai", "Long", "Hà"];

  let seed = 20260515;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const dowFactor = [0.65, 1.25, 1.3, 1.15, 1.1, 0.95, 0.72];
  const rows = [];
  let idx = 1;

  for (let offset = 55; offset >= 0; offset -= 1) {
    const key = addDaysToKey(todayKey, -offset);
    const [y, m, d] = key.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const growthFactor = 0.85 + ((55 - offset) / 55) * 0.45;
    const expected = 5.5 * dowFactor[dow] * growthFactor;
    const count = Math.max(1, Math.round(expected + (rand() - 0.5) * 3));

    for (let k = 0; k < count; k += 1) {
      const isRecent = offset <= 10;
      const weighted = masters.map((item) => ({
        name: item.name,
        w: item.weight * (isRecent ? item.trend : 1),
      }));
      const totalW = weighted.reduce((s, x) => s + x.w, 0);
      let r = rand() * totalW;
      let chosenMaster = weighted[0].name;
      for (const item of weighted) {
        r -= item.w;
        if (r <= 0) {
          chosenMaster = item.name;
          break;
        }
      }

      const bachelor = bachelors[Math.floor(rand() * bachelors.length)];
      const cert = certs[Math.floor(rand() * certs.length)];
      const exp = exps[Math.floor(rand() * exps.length)];
      const fullName = `${firstNames[idx % firstNames.length]} ${midNames[(idx * 3) % midNames.length]} ${lastNames[(idx * 7) % lastNames.length]}`;
      const hasPhone = rand() > 0.08;
      const hasEmail = rand() > 0.12;
      const isDup = idx > 20 && rand() < 0.06;
      const phoneNum = hasPhone
        ? `09${String(10000000 + ((isDup ? idx - 12 : idx) * 7919) % 89999999).slice(0, 8)}`
        : "";
      const email = hasEmail ? `ungvien${isDup ? idx - 12 : idx}@gmail.com` : "";
      const hh = String(8 + Math.floor(rand() * 12)).padStart(2, "0");
      const mm = String(Math.floor(rand() * 60)).padStart(2, "0");

      rows.push({
        time: `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y} ${hh}:${mm}:00`,
        "ho va ten": fullName,
        email,
        sdt: phoneNum,
        "nganh tot nghiep dh": bachelor,
        "chung chi": cert,
        "kinh nghiem": exp,
        "nganh hoc thac si quan tam": chosenMaster,
      });
      idx += 1;
    }
  }

  const sources = [
    { name: "Facebook Lead Ads SĐH", leads: Math.round(rows.length * 0.44) },
    { name: "Landing Page VNUIS", leads: Math.round(rows.length * 0.27) },
    { name: "Zalo OA / Hotline", leads: Math.round(rows.length * 0.16) },
    { name: "Hội thảo & Cựu SV giới thiệu", leads: Math.max(1, rows.length - Math.round(rows.length * 0.87)) },
  ];

  return { rows, sources };
}
