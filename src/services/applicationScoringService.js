/**
 * Deterministic Multi-Criteria Decision Analysis (MCDA) Scoring Engine
 * for prioritizing Maatram Foundation admission applications (0-100 scale).
 */

function toBool(val) {
  if (val === true || val === 1) return true;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    return s === "true" || s === "yes" || s === "1";
  }
  return false;
}

function toNum(val) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const cleaned = String(val).replace(/[^0-9.-]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function resolveTwelfthPercentage(app = {}, ext = {}) {
  const direct = toNum(app.twelfth_percentage ?? ext.twelfthPercentage ?? ext.TwelfthPercentage);
  if (direct !== null && direct >= 0 && direct <= 100) return direct;
  const obtained = toNum(app.twelfth_total_marks ?? ext.twelfthTotalMarks ?? ext.TwelfthTotalMarks);
  const max = toNum(app.twelfth_max_marks ?? ext.twelfthMaxMarks ?? ext.TwelfthMaxMarks) || 600;
  if (obtained !== null && max > 0) {
    return Math.min(100, Math.max(0, (obtained / max) * 100));
  }
  return null;
}

function getSubjectMarks(subjects, patterns) {
  if (!Array.isArray(subjects)) return null;
  for (const sub of subjects) {
    const name = String(sub?.subjectName || sub?.name || sub?.subject || "").trim();
    if (!name) continue;
    if (patterns.some((re) => re.test(name))) {
      const val = toNum(sub?.marksObtained ?? sub?.marks);
      if (val !== null) return val;
    }
  }
  return null;
}

function computeCutoffFromSubjects(subjects, category) {
  const physics = getSubjectMarks(subjects, [/phys/i]);
  const chemistry = getSubjectMarks(subjects, [/chem/i]);
  if (physics === null || chemistry === null) return null;

  if (category === "engineering") {
    const maths = getSubjectMarks(subjects, [/math/i]);
    if (maths === null) return null;
    return Number((maths + physics / 2 + chemistry / 2).toFixed(2));
  }
  if (category === "paramedical") {
    let biology = getSubjectMarks(subjects, [/bio/i]);
    if (biology === null) {
      const botany = getSubjectMarks(subjects, [/botan/i]);
      const zoology = getSubjectMarks(subjects, [/zool/i]);
      if (botany !== null && zoology !== null) biology = (botany + zoology) / 2;
      else biology = botany ?? zoology;
    }
    if (biology === null) return null;
    return Number((biology + physics / 2 + chemistry / 2).toFixed(2));
  }
  return null;
}

function resolveEffectiveCutoff(app = {}, ext = {}) {
  const degreeRaw = app.preferred_degree || ext.preferredDegree || "";
  const category = resolveDegreeCategory(degreeRaw);
  const subjects = app.twelfth_subjects || app.Twelfth_subjects || ext.twelfthSubjects || ext.TwelfthSubjects || [];
  if (category === "engineering") {
    return (
      toNum(app.engineering_cutoff ?? ext.engineeringCutoff ?? app.twelfth_cutoff ?? ext.twelfthCutoff ?? ext.TwelfthCutoff) ??
      computeCutoffFromSubjects(subjects, "engineering")
    );
  }
  if (category === "paramedical") {
    return (
      toNum(app.paramedical_cutoff ?? ext.paramedicalCutoff ?? app.twelfth_cutoff ?? ext.twelfthCutoff ?? ext.TwelfthCutoff) ??
      computeCutoffFromSubjects(subjects, "paramedical")
    );
  }
  return (
    toNum(app.twelfth_cutoff ?? ext.twelfthCutoff ?? ext.TwelfthCutoff ?? app.engineering_cutoff ?? app.paramedical_cutoff) ??
    computeCutoffFromSubjects(subjects, "engineering") ??
    computeCutoffFromSubjects(subjects, "paramedical")
  );
}

function resolveDegreeCategory(degreeRaw) {
  const d = String(degreeRaw || "").toLowerCase();
  if (d.includes("eng") || d.includes("b.e") || d.includes("b.tech") || d.includes("btech")) {
    return "engineering";
  }
  if (d.includes("nurs") || d.includes("para") || d.includes("med") || d.includes("pharm")) {
    return "paramedical";
  }
  if (d.includes("art") || d.includes("sci") || d.includes("b.sc") || d.includes("b.a") || d.includes("b.com") || d.includes("bba") || d.includes("bca")) {
    return "arts";
  }
  return "other";
}

function scoreFamilyPriority(app = {}, ext = {}) {
  const reasons = [];
  const familySituation = String(app.family_situation || ext.familySituation || "").toLowerCase();
  const gender = String(app.gender || ext.gender || "").trim().toLowerCase();
  const isOrphan = toBool(app.orphan ?? ext.orphan) || familySituation.includes("orphan");
  const isSingleParent =
    toBool(app.single_parent ?? ext.singleParent) ||
    familySituation.includes("single");
  const isDifferentlyAbled = toBool(app.differently_abled ?? ext.differentlyAbled);
  const isTransgender =
    gender.includes("trans") || gender.includes("non-binary") || gender.includes("nonbinary") || gender.includes("third");
  const isFemale = !isTransgender && (gender === "female" || gender === "f" || gender === "girl");
  const isMale = !isTransgender && (gender === "male" || gender === "m" || gender === "boy");

  let result;
  if (isOrphan) {
    reasons.push("Orphan child (+40)");
    result = { points: 40, tierLabel: "Orphan", isTier1or2: true, isVulnerable: true, isSpecialPriority: false, reasons };
  } else if (isSingleParent && isTransgender) {
    reasons.push("Single-parent transgender/non-binary scholar (+38)");
    result = { points: 38, tierLabel: "Single Parent (Transgender)", isTier1or2: true, isVulnerable: true, isSpecialPriority: true, reasons };
  } else if (isSingleParent && isFemale) {
    reasons.push("Single-parent girl child (+34)");
    result = { points: 34, tierLabel: "Single Parent (Girl)", isTier1or2: true, isVulnerable: true, isSpecialPriority: false, reasons };
  } else if (isTransgender) {
    reasons.push("Transgender/non-binary scholar priority (+32)");
    result = { points: 32, tierLabel: "Transgender", isTier1or2: true, isVulnerable: true, isSpecialPriority: true, reasons };
  } else if (isSingleParent && isMale) {
    reasons.push("Single-parent boy (+28)");
    result = { points: 28, tierLabel: "Single Parent (Boy)", isTier1or2: false, isVulnerable: true, isSpecialPriority: false, reasons };
  } else if (isSingleParent) {
    reasons.push("Single-parent scholar (+30)");
    result = { points: 30, tierLabel: "Single Parent", isTier1or2: false, isVulnerable: true, isSpecialPriority: false, reasons };
  } else if (isFemale) {
    reasons.push("Girl child (+16)");
    result = { points: 16, tierLabel: "Girl Child", isTier1or2: false, isVulnerable: false, isSpecialPriority: false, reasons };
  } else {
    reasons.push("Both parents (+10)");
    result = { points: 10, tierLabel: "Both Parents", isTier1or2: false, isVulnerable: false, isSpecialPriority: false, reasons };
  }

  if (isDifferentlyAbled) {
    const bonus = Math.min(8, 40 - result.points);
    result.points += bonus;
    result.isVulnerable = true;
    result.isSpecialPriority = true;
    result.tierLabel = `${result.tierLabel} · Differently Abled`;
    result.reasons.push(
      bonus > 0
        ? `Differently abled priority (+${bonus}, capped at 40)`
        : "Differently abled priority (already at max 40)"
    );
  }

  return result;
}

function scoreEconomicNeed(app = {}, ext = {}, annualIncomeValue) {
  const reasons = [];
  let points = 0;

  const income = toNum(annualIncomeValue ?? app.family_annual_income ?? ext.annualIncome);
  let isEconomicallyBackward = false;
  if (income === null) {
    reasons.push("Annual income not provided (+0)");
  } else if (income <= 100000) {
    points += 15;
    isEconomicallyBackward = true;
    reasons.push(`Low family income ₹${income.toLocaleString("en-IN")} (+15)`);
  } else if (income <= 200000) {
    points += 10;
    isEconomicallyBackward = true;
    reasons.push(`Moderate-low income ₹${income.toLocaleString("en-IN")} (+10)`);
  } else if (income <= 300000) {
    points += 5;
    reasons.push(`Income ₹${income.toLocaleString("en-IN")} (+5)`);
  } else {
    reasons.push(`Income ₹${income.toLocaleString("en-IN")} (+0)`);
  }

  if (toBool(app.first_graduate ?? ext.firstGraduate)) {
    points += 4;
    reasons.push("First-generation graduate (+4)");
  }
  if (toBool(app.seven_point_five_eligible ?? ext.sevenPointFiveEligible)) {
    points += 3;
    reasons.push("7.5% Govt. school quota (+3)");
  }

  const housing = String(app.housing_status || ext.residenceType || "").toLowerCase();
  const siblingsStudying = toNum(app.siblings_studying_count ?? ext.siblingsStudyingCount) || 0;
  if (points < 25 && (housing.includes("rent") || siblingsStudying >= 2)) {
    const bonus = Math.min(2, 25 - points);
    points += bonus;
    reasons.push(housing.includes("rent") ? `Rented home (+${bonus})` : `Multiple siblings studying (+${bonus})`);
  }

  return { points: Math.min(25, points), isEconomicallyBackward, reasons };
}

function scoreAcademicMerit(app = {}, ext = {}) {
  const reasons = [];
  const degreeRaw = app.preferred_degree || ext.preferredDegree || "";
  const category = resolveDegreeCategory(degreeRaw);
  const subjects = app.twelfth_subjects || app.Twelfth_subjects || ext.twelfthSubjects || ext.TwelfthSubjects || [];
  const enggCutoff =
    toNum(app.engineering_cutoff ?? ext.engineeringCutoff ?? app.twelfth_cutoff ?? ext.twelfthCutoff ?? ext.TwelfthCutoff) ??
    computeCutoffFromSubjects(subjects, "engineering");
  const paraCutoff =
    toNum(app.paramedical_cutoff ?? ext.paramedicalCutoff ?? app.twelfth_cutoff ?? ext.twelfthCutoff ?? ext.TwelfthCutoff) ??
    computeCutoffFromSubjects(subjects, "paramedical");
  const twelfthPct = resolveTwelfthPercentage(app, ext);

  if (category === "engineering") {
    if (enggCutoff === null) {
      reasons.push("Engineering cutoff missing (+0)");
      return { points: 0, academicStatus: "needs_review", gateFailed: false, reasons };
    }
    if (enggCutoff >= 190) {
      reasons.push(`Engineering cutoff ${enggCutoff} >= 190 (+35)`);
      return { points: 35, academicStatus: "good", gateFailed: false, reasons };
    }
    if (enggCutoff >= 175) {
      const pts = Math.round(26 + ((enggCutoff - 175) / 15) * 8);
      reasons.push(`Engineering cutoff ${enggCutoff} >= 175 (+${pts})`);
      return { points: pts, academicStatus: "good", gateFailed: false, reasons };
    }
    if (enggCutoff >= 165) {
      const pts = Math.round(16 + ((enggCutoff - 165) / 10) * 9);
      reasons.push(`Engineering cutoff ${enggCutoff} in 165-174 review band (+${pts})`);
      return { points: pts, academicStatus: "needs_review", gateFailed: false, reasons };
    }
    const pts = Math.max(0, Math.round((enggCutoff / 165) * 15));
    reasons.push(`Engineering cutoff ${enggCutoff} < 165 (+${pts})`);
    return { points: pts, academicStatus: "low", gateFailed: false, reasons };
  }

  if (category === "arts") {
    if (twelfthPct === null) {
      reasons.push("12th percentage missing (+0)");
      return { points: 0, academicStatus: "needs_review", gateFailed: false, reasons };
    }
    if (twelfthPct < 75) {
      const pts = Math.max(0, Math.round((twelfthPct / 75) * 10));
      reasons.push(`Arts & Science 12th score ${twelfthPct.toFixed(1)}% < 75% (+${pts})`);
      return { points: pts, academicStatus: "reject_gate", gateFailed: true, reasons };
    }
    if (twelfthPct >= 90) {
      reasons.push(`Arts & Science 12th score ${twelfthPct.toFixed(1)}% >= 90% (+35)`);
      return { points: 35, academicStatus: "good", gateFailed: false, reasons };
    }
    const pts = Math.round(22 + ((twelfthPct - 75) / 15) * 12);
    reasons.push(`Arts & Science 12th score ${twelfthPct.toFixed(1)}% >= 75% (+${pts})`);
    return { points: pts, academicStatus: "good", gateFailed: false, reasons };
  }

  if (category === "paramedical") {
    const scorePct = paraCutoff !== null ? (paraCutoff / 200) * 100 : twelfthPct;
    if (scorePct === null) {
      reasons.push("Paramedical cutoff / 12th % missing (+0)");
      return { points: 0, academicStatus: "needs_review", gateFailed: false, reasons };
    }
    if (scorePct >= 75) {
      const pts = Math.min(35, Math.round(22 + ((scorePct - 75) / 25) * 13));
      reasons.push(`Paramedical academic score ${scorePct.toFixed(1)}% (+${pts})`);
      return { points: pts, academicStatus: "good", gateFailed: false, reasons };
    }
    if (scorePct >= 60) {
      const pts = Math.round(14 + ((scorePct - 60) / 15) * 7);
      reasons.push(`Paramedical academic score ${scorePct.toFixed(1)}% needs review (+${pts})`);
      return { points: pts, academicStatus: "needs_review", gateFailed: false, reasons };
    }
    const pts = Math.max(0, Math.round((scorePct / 60) * 12));
    reasons.push(`Paramedical academic score ${scorePct.toFixed(1)}% < 60% (+${pts})`);
    return { points: pts, academicStatus: "low", gateFailed: false, reasons };
  }

  // Fallback for unspecified degree: use 12th %
  if (twelfthPct !== null) {
    const pts = Math.min(35, Math.max(0, Math.round((twelfthPct / 100) * 35)));
    reasons.push(`12th percentage ${twelfthPct.toFixed(1)}% (+${pts})`);
    return {
      points: pts,
      academicStatus: twelfthPct >= 75 ? "good" : "needs_review",
      gateFailed: false,
      reasons,
    };
  }
  reasons.push("Academic scores pending (+0)");
  return { points: 0, academicStatus: "needs_review", gateFailed: false, reasons };
}

/**
 * Evaluates a single application and returns priority score, tier, rank, and reasons.
 */
function scoreApplication(app = {}, ext = {}, annualIncomeValue) {
  const family = scoreFamilyPriority(app, ext);
  const economic = scoreEconomicNeed(app, ext, annualIncomeValue);
  const academic = scoreAcademicMerit(app, ext);

  const priority_score = Math.min(100, Math.max(0, family.points + economic.points + academic.points));
  const score_reasons = [...family.reasons, ...economic.reasons, ...academic.reasons];

  let priority_tier = "Needs Review";
  let priority_rank = 3;

  if (academic.gateFailed) {
    // Hard gate: Arts & Science < 75% — elevate priority/vulnerable categories for human review
    if (family.isTier1or2 || family.isSpecialPriority) {
      priority_tier = "Needs Review";
      priority_rank = 3;
      score_reasons.push("Elevated to Needs Review due to priority category (Orphan / Single-Parent Girl / Transgender / Differently Abled)");
    } else {
      priority_tier = "Rejection Suggested";
      priority_rank = 4;
    }
  } else if (academic.academicStatus === "low") {
    if (family.isSpecialPriority || (family.isVulnerable && economic.isEconomicallyBackward)) {
      priority_tier = "Needs Review";
      priority_rank = 3;
      score_reasons.push("Elevated to Needs Review due to family, special priority & economic vulnerability");
    } else {
      priority_tier = "Rejection Suggested";
      priority_rank = 4;
    }
  } else if (priority_score >= 75 && academic.academicStatus === "good") {
    priority_tier = "Strong Recommend";
    priority_rank = 1;
  } else if (academic.academicStatus === "good" && priority_score >= 55) {
    priority_tier = "Good Candidate";
    priority_rank = 2;
  } else if (academic.academicStatus === "good") {
    priority_tier = "Good Candidate";
    priority_rank = 2;
  } else if (academic.academicStatus === "needs_review" || priority_score >= 40) {
    priority_tier = "Needs Review";
    priority_rank = 3;
  } else {
    priority_tier = "Rejection Suggested";
    priority_rank = 4;
  }

  return {
    priority_score,
    priority_tier,
    priority_rank,
    score_reasons,
    score_breakdown: {
      family: family.points,
      economic: economic.points,
      academic: academic.points,
      family_label: family.tierLabel,
    },
  };
}

module.exports = {
  scoreApplication,
  resolveEffectiveCutoff,
};
