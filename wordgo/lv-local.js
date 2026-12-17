// 词汇量水平解读的「当地对照」（#148，创始人 2026-12-17 定）：界面语言不是中文时，把中国学段、中国教育部的出处
// 换成那个语言用户熟悉的对照。中文界面不用这个文件，和以前完全一样。
// 数字和出处照三份清单（项目文件 多语言/英语-中国内容替换清单.md、日语-当地对照清单.md、当地对照-韩语.md），不要自己改。
// 这里的文字本来就是各语言写的（不是中文的翻译），所以不放进 strings.*.js。
//
// LV_LOCAL[界面语言][学习语言](base) → 换过的 { bands, refs, note, res, det, sayR }；没有的组合照用 base（只是翻译过的中文对照）。
// base 是 wordgo.js 的 LV_LANGS[学习语言]；res/det 的第一行是「国内学段」，这里换掉或去掉。参考序号从 1 数。

const CN_FIRST = (rows, b) => rows[0] && rows[0][1] === b.cn; // 第一行是不是「国内学段」
const dropCn = (rows, b) => (CN_FIRST(rows, b) ? rows.slice(1) : rows);
const idx = (base, b) => base.bands.indexOf(b);

// 英语模式：「国内学段」换成 local[i]（每档一组 [结果页的行…] 和 [详情页的行…]），出处第 8、9 条（中国教育部两份）换成 refs
function swapEn(base, { note, refs, res, det }) {
  return {
    ...base, note,
    refs: [...base.refs.slice(0, 7), ...refs],
    res: b => { const i = idx(base, b); return [...res(i), ...dropCn(base.res(b), b)]; },
    det: b => { const i = idx(base, b); return [...det(i), ...dropCn(base.det(b), b)]; },
  };
}
// 日语模式：「国内学段」这一行不显示，只给这一行用的第 4 条出处（中国高中日语课标）也不列
function hideJaCn(base) {
  return { ...base, refs: base.refs.slice(0, 3), res: b => dropCn(base.res(b), b), det: b => dropCn(base.det(b), b) };
}
const R = (a, refs) => (a ? [a, refs] : null); // 有值才显示
const rows = list => list.filter(x => x && x[1]);

// ---------- 英语界面（英语-中国内容替换清单） ----------
const EN_CAM = ["Below A2 Key", "A2 Key", "B1 Preliminary", "B2 First", "B2 First – C1 Advanced", "C1 Advanced", "C2 Proficiency", "C2 Proficiency"];
const EN_TOEIC = ["120–220", "225–545", "550–780", "785–940", "785 or higher", "945 or higher", "945 or higher (the TOEIC mapping stops at C1)", "945 or higher (the TOEIC mapping stops at C1)"];
const EN_TOEIC_SHORT = ["120–220", "225–545", "550–780", "785–940", "785+", "945+", "945+", "945+"];
const EN_REFS = [
  { t: 'Cambridge University Press & Assessment. <i>Cambridge English Qualifications: General and higher education</i> (A2 Key, B1 Preliminary, B2 First, C1 Advanced, C2 Proficiency). https://www.cambridgeenglish.org/exams-and-tests/qualifications/general/',
    b: "Each Cambridge English qualification is named after its CEFR level (A2 Key, B1 Preliminary, B2 First, C1 Advanced, C2 Proficiency).",
    n: "Cambridge English and TOEIC levels are matched through the CEFR, so they are approximate." },
  { t: 'ETS. <i>Mapping the TOEIC® tests on the Common European Framework of Reference for Languages</i>. https://www.ets.org/pdfs/toeic/toeic-mapping-cefr-reference.pdf',
    b: "Official minimum Listening + Reading scores for each CEFR level: A1 60+60=120, A2 110+115=225, B1 275+275=550, B2 400+385=785, C1 490+455=945. The upper end of each range is the next level's minimum minus 5.",
    n: "For Reading C1 (455), 45% of the experts agreed; for the other levels, two thirds. The TOEIC mapping stops at C1." },
];
const EN_EN = base => swapEn(base, {
  note: "Counted in word families, as in the test. Exam scores, native-speaker ages and Cambridge English levels are approximate comparisons.",
  refs: EN_REFS,
  res: i => [["Cambridge English / TOEIC", `${EN_CAM[i]} · TOEIC ${EN_TOEIC_SHORT[i]}`]],
  det: i => [["Cambridge English", EN_CAM[i], [8]], ["TOEIC Listening & Reading", EN_TOEIC[i], [9]]],
});

// ---------- 日语界面（日语-当地对照清单） ----------
const JA_SCHOOL = ["小学校（学習指導要領 600～700語程度）", "", "中学校（小学校から累計 2,200～2,500語程度）", "高等学校（小・中・高の累計 4,000～5,000語程度）", "", "", "", ""];
const JA_EIKEN = ["3級", "準2級・準2級プラス", "2級", "準1級", "準1級～1級", "1級", "1級以上", "1級以上"];
const JA_TOEIC = ["120", "225", "550", "785", "785～945", "945", "945以上", "945以上"];
const JA_REFS = [
  { t: "文部科学省『中学校学習指導要領（平成29年告示）解説 外国語編』p.33～34。https://www.mext.go.jp/content/20210531-mxt_kyoiku01-100002608_010.pdf",
    b: "中央教育審議会の整理として「小学校で600～700語程度，中学校で1,600～1,800語程度，高等学校で1,800～2,500語程度」。",
    n: "学習指導要領は「語」の数で示されており、ワードファミリーの数とは直接比べられません（一つのワードファミリーにはふつう複数の語が含まれます）。語彙数と学年の対応を示した研究はないため、累計の語数が当てはまる段に表示しています。" },
  { t: "英検協会「英検CSEスコアとは」https://www.eiken.or.jp/cse/ ／ 英検協会 2024-02-09 お知らせ（準2級プラス新設）https://www.eiken.or.jp/eiken/info/2024/pdf/20240209_info_2025newgrade.pdf",
    b: "各級で算出できる CEFR：C1＝1級、B2＝準1級・1級、B1＝2級・準1級、A2＝準2級・準2級プラス・2級、A1＝3級・準2級・準2級プラス。準2級プラスは CEFR A2 まで算出。",
    n: "英検と語彙数を直接対照した研究はないため、この表の CEFR レベルから換算しています（おおよその対照です）。英検の対照は C1 までのため、C2 は「1級以上」としています。" },
  { t: "ETS (2025). <i>Mapping the TOEIC® tests on the CEFR</i>. https://www.ets.org/pdfs/toeic/toeic-mapping-cefr-reference.pdf",
    b: "Listening/Reading の最低点：A1 60/60、A2 110/115、B1 275/275、B2 400/385、C1 490/455（合計 120、225、550、785、945）。",
    n: "TOEIC と語彙数を直接対照した研究はないため、CEFR レベルから換算しています（おおよその対照です）。TOEIC の対照は C1 までのため、C2 は「945以上」としています。" },
];
const JA_EN = base => swapEn(base, {
  note: "テストと同じくワードファミリーで数えています。試験のスコア、ネイティブの年齢、学校段階はいずれもおおよその対照です。",
  refs: JA_REFS,
  res: i => rows([["学校段階", JA_SCHOOL[i]], ["英検 / TOEIC", `${JA_EIKEN[i]} · TOEIC L&R ${JA_TOEIC[i]}`]]),
  det: i => rows([["学校段階", JA_SCHOOL[i], [8]], ["英検", JA_EIKEN[i], [9]], ["TOEIC L&R", JA_TOEIC[i], [10]]]),
});

// ---------- 韩语界面（当地对照-韩语，第二版） ----------
const KO_EDU = ["초등학교(교육과정 600단어 이내)", "중학교~고등학교 공통영어(교육과정 1,500~1,800단어 이내)", "고등학교 선택과목·수능(교육과정 2,000~3,500단어 이내)", "", "", "", "", ""];
const KO_EDU_R = [[8], [8], [8, 9], [], [], [], [], []];
const KO_TOEIC = ["120~220", "225~545", "550~780", "785~940", "785 이상", "945 이상", "945 이상", "945 이상"];
const KO_REFS = [
  { t: "교육부. (2022). 『영어과 교육과정』. 교육부 고시 제2022-33호 [별책 14]. https://www.goe.go.kr/resource/old/BBSMSTR_000000030136/BBS_202307111028067791.pdf",
    b: "[별표 3] 어휘: 초등 3~4학년 300단어 이내, 5~6학년 300단어 이내(누계 600단어 이내), 중학교 1,500단어 이내, 고등학교 공통영어 1,800단어 이내, 영어Ⅰ 2,000·영어Ⅱ 2,500단어 이내, 심화 영어 독해와 작문 3,500단어 이내.",
    n: "교육과정은 단어 수 기준이며, 한 단어족에는 보통 여러 단어가 포함되므로 단어족 수와 직접 비교할 수 없습니다." },
  { t: "교육부. (2023.12.27.). 「미래 사회를 대비하는 2028 대학입시제도 개편 확정안」 보도자료 별첨.",
    b: "수능 영어 출제 범위는 「공통(영어Ⅰ, 영어Ⅱ)」이며 2028학년도 이후에도 같습니다.",
    n: "영어Ⅰ·영어Ⅱ의 교육과정 어휘는 각각 2,000단어, 2,500단어 이내로 2,000~4,000 구간에 해당합니다." },
  { t: "ETS. <i>Mapping the TOEIC® tests on the CEFR</i>. https://www.ets.org/pdfs/toeic/toeic-mapping-cefr-reference.pdf",
    b: "듣기·읽기 각 등급 최저 점수의 합: A1 60+60, A2 110+115, B1 275+275, B2 400+385, C1 490+455. 범위의 상한은 다음 등급 최저 점수에서 5를 뺀 값입니다.",
    n: "읽기 C1 기준인 455점은 전문가의 45%만 동의한 값이며, 다른 등급은 3분의 2 이상이 동의했습니다. TOEIC은 C1까지만 대응합니다." },
];
const KO_EN = base => swapEn(base, {
  note: "테스트와 같이 단어족 기준입니다. 시험 점수, 원어민 연령, 한국 교육과정은 모두 대략적인 비교입니다.",
  refs: KO_REFS,
  res: i => rows([["한국 교육과정", KO_EDU[i]], ["TOEIC", KO_TOEIC[i]]]),
  det: i => rows([R(KO_EDU[i], KO_EDU_R[i]) && ["한국 교육과정", KO_EDU[i], KO_EDU_R[i]], ["TOEIC", KO_TOEIC[i], [10]]]),
});

export const LV_LOCAL = {
  en: { en: EN_EN, ja: hideJaCn },
  ja: { en: JA_EN, ja: hideJaCn },
  ko: { en: KO_EN, ja: hideJaCn },
};
