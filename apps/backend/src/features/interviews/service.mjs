import { createId, nowIso } from "../../store.mjs";
import { createVertexClient } from "./vertex-client.mjs";

export function createInitialQuestion(profile, session) {
  const name = profile?.fullName || "応募者";
  const role = session.condition?.jobRole || "希望職種";
  return {
    id: createId("q"),
    type: "fixed_profile_check",
    text: `${name}さん、本日は${role}の面接練習です。まず、この職種を志望する理由を教えてください。`,
    createdAt: nowIso()
  };
}

export function analyzeAnswer(profile, _session, answerText) {
  const abstractHints = [];
  if (!/[0-9０-９]/.test(answerText)) abstractHints.push("成果や規模を示す数値が不足しています。");
  if (answerText.length < 40) abstractHints.push("回答が短く、背景・行動・結果の説明が不足しています。");

  const contradictionCandidates = [];
  if (profile?.workHistory && answerText.includes("未経験")) {
    contradictionCandidates.push("登録職歴がある一方で、回答では未経験と述べています。意図の確認が必要です。");
  }

  return {
    abstractionLevel: abstractHints.length ? "high" : "medium",
    abstractHints,
    contradictionCandidates,
    needsDeepDive: abstractHints.length > 0 || contradictionCandidates.length > 0,
    recommendedFocus: abstractHints.length ? "成果を数値で補足する" : "具体例をさらに深掘りする"
  };
}

function followUpTexts(answerText) {
  const statement = answerText.trim().split(/[。！？!?\n]/u).filter(Boolean).at(-1)?.trim();
  if (!statement) return [];
  const excerpt = Array.from(statement);
  const anchor = excerpt.length > 52 ? excerpt.slice(0, 51).join("") + "…" : statement;
  const questions = /志望|魅力|興味|携わりたい|目指/.test(statement)
    ? ["そう考えるきっかけになった経験を教えてください。", "希望する仕事のどんな場面で、それを実現したいですか。"]
    : /担当|設計|実装|開発|改善|工夫/.test(statement)
      ? ["その中で、ご自身が判断したことを一つ教えてください。", "その判断が役立ったか、どのように確かめましたか。"]
      : ["そうお話しされた背景を、具体的な場面を一つ挙げて教えてください。"];
  return questions.map(question => "「" + anchor + "」とのことですね。" + question);
}

export function createNextQuestion(lastAnalysis, session, answerText = session.answers?.at(-1)?.text || "") {
  const text = followUpTexts(answerText).find(candidate => !isQuestionUsed(session, candidate))
    || "次に、" + (session.condition?.theme || "今回のテーマ") + "について、印象に残っている経験を一つ教えてください。";
  return ensureDistinctQuestion({ id: createId("q"), type: lastAnalysis?.needsDeepDive ? "deep_dive" : "normal", text, createdAt: nowIso() }, session);
}

const fallbackQuestionTexts = [
  "直前の回答で、あなた自身が担当した部分と具体的な行動を教えてください。",
  "その経験で最も難しかった点と、解決のために工夫したことを教えてください。",
  "その取り組みの結果を、数値や周囲の反応を含めて教えてください。",
  "その経験から得た学びを、希望する仕事でどのように活かしますか。",
  "周囲と意見が異なった場面で、どのように合意形成したか教えてください。",
  "期限や制約がある中で、優先順位をどのように決めましたか。",
  "失敗や想定外の問題が起きたとき、どのように立て直しましたか。",
  "自分の強みが最も発揮された具体的な場面を教えてください。",
  "今後さらに伸ばしたい能力と、そのために取り組んでいることを教えてください。",
  "入社後に実現したいことと、その理由を具体的に教えてください。"
];

function normalizeQuestion(text) {
  return String(text || "").normalize("NFKC").toLowerCase().replace(/[\s、。！？!?・「」『』（）()［］\[\]]/g, "");
}

function isQuestionUsed(session, text) {
  const normalized = normalizeQuestion(text);
  return !normalized || session.questions?.some(question => normalizeQuestion(question.text) === normalized);
}

export function ensureDistinctQuestion(question, session) {
  if (!isQuestionUsed(session, question?.text)) return question;

  const start = Math.max(0, (session.questions?.length || 1) - 1);
  for (let offset = 0; offset < fallbackQuestionTexts.length; offset += 1) {
    const text = fallbackQuestionTexts[(start + offset) % fallbackQuestionTexts.length];
    if (!isQuestionUsed(session, text)) return { ...question, type: "fallback", text };
  }

  return {
    ...question,
    type: "fallback",
    text: `${(session.questions?.length || 0) + 1}つ目の観点として、これまでの回答とは異なる経験から、あなたの判断と行動を教えてください。`
  };
}

export function appendUtterance(session, role, text, type) {
  const utterance = { id: createId("utt"), role, type, text, sequenceNo: session.utterances.length + 1, createdAt: nowIso() };
  session.utterances.push(utterance);
  return utterance;
}

const textSchema = { type: "OBJECT", properties: { text: { type: "STRING" }, type: { type: "STRING" } }, required: ["text", "type"] };
const analysisSchema = {
  type: "OBJECT",
  properties: {
    abstractionLevel: { type: "STRING", enum: ["low", "medium", "high"] },
    abstractHints: { type: "ARRAY", items: { type: "STRING" } },
    contradictionCandidates: { type: "ARRAY", items: { type: "STRING" } },
    needsDeepDive: { type: "BOOLEAN" },
    recommendedFocus: { type: "STRING" }
  },
  required: ["abstractionLevel", "abstractHints", "contradictionCandidates", "needsDeepDive", "recommendedFocus"]
};
const answerTurnSchema = {
  type: "OBJECT",
  properties: {
    analysis: analysisSchema,
    nextQuestion: textSchema
  },
  required: ["analysis", "nextQuestion"]
};

const RECENT_CONTEXT_UTTERANCES = 6;

export function interviewContext(profile, session) {
  const conversation = (session.utterances || [])
    .slice(-RECENT_CONTEXT_UTTERANCES)
    .map(item => ({ role: item.role, text: item.text }));
  return JSON.stringify({ profile, condition: session.condition, conversation });
}

export function createInterviewAiService({ vertex = createVertexClient(), logger = console } = {}) {
  const systemInstruction = "あなたは日本語の面接練習を支援する面接官です。入力データだけを根拠にし、個人情報を推測せず、矛盾は断定せず確認候補として扱ってください。深掘りでは直前の回答に実際に出た言葉や行動を短く取り上げ、まだ答えられていない一点を平易な日本語で尋ねてください。志望理由にはきっかけ、行動には判断理由など、回答に合う観点を選んでください。話題を変える場合は切り替えを明示してください。JSONスキーマに従ってください。";
  return {
    async initialQuestion(profile, session) {
      try {
        const result = await vertex.generateJson({
          systemInstruction,
          responseSchema: textSchema,
          prompt: `次のプロフィールと面接条件に合う最初の質問を1つ作成してください。テーマに沿った一つの話題を、短い一問で尋ねてください。\n${interviewContext(profile, session)}`
        });
        return { id: createId("q"), type: result.type || "initial", text: result.text, createdAt: nowIso() };
      } catch (error) {
        logger.warn?.("Gemini initial question fallback", { code: error.code, finishReason: error.finishReason });
        return createInitialQuestion(profile, session);
      }
    },
    async analyze(profile, session, answerText) {
      try {
        return await vertex.generateJson({
          systemInstruction,
          responseSchema: analysisSchema,
          prompt: `直前の質問と回答を分析してください。数値の有無だけで機械的に断定せず、具体性と整合性を評価してください。\n回答: ${JSON.stringify(answerText)}\n${interviewContext(profile, session)}`
        });
      } catch (error) {
        logger.warn?.("Gemini answer analysis fallback", { code: error.code, finishReason: error.finishReason });
        return analyzeAnswer(profile, session, answerText);
      }
    },
    async analyzeAndNext(profile, session, answerText) {
      let result;
      try {
        result = await vertex.generateJson({
        systemInstruction,
        responseSchema: answerTurnSchema,
        prompt: `直前の質問と回答を次の順序で分析し、その分析に基づく第${session.questions.length + 1}問を1つ作成してください。

分析要件:
1. 回答を要約・一般化・抽象化せず、回答原文に含まれる抽象的な表現や具体性不足を検知する。
2. 検知結果を abstractionLevel の low / medium / high で示す。抽象的な表現が少なく具体的であるほど low とする。
3. 「頑張った」「改善した」「貢献した」など、行動や成果の実体が分からない表現、および主体、状況、課題、本人の行動、判断理由、担当範囲、成果、数値、期間が不足している箇所を abstractHints に原文と対応づけて記載する。ただし、数値がないことだけで抽象的と断定しない。
4. プロフィール、面接条件、過去の発言、直前の回答を比較し、不一致の可能性を contradictionCandidates に記載する。推測で矛盾を作らず、矛盾を事実として断定しない。
5. 矛盾候補または回答理解に重要な具体性不足があれば needsDeepDive を true にし、最優先で確認すべき論点を recommendedFocus に記載する。

次質問の要件:
- needsDeepDive が true の場合は type を deep_dive とし、recommendedFocus、contradictionCandidates、abstractHints のうち最も重要な1点を直接確認する質問にする。
- 矛盾候補を扱う場合は、回答者を否定せず「認識が合っているか」を確認できる表現にする。
- needsDeepDive が false の場合は type を normal とし、面接条件に沿って会話を前進させる。
- 1回に尋ねる論点は1つに絞り、過去の質問と同じ文面・同じ論点を繰り返さない。
- analysis と無関係な深掘り質問を作らない。

回答: ${JSON.stringify(answerText)}
入力コンテキスト: ${interviewContext(profile, session)}`
        });
      } catch (error) {
        logger.warn?.("Gemini answer turn fallback", { code: error.code, finishReason: error.finishReason });
        const analysis = analyzeAnswer(profile, session, answerText);
        return { analysis, nextQuestion: createNextQuestion(analysis, session, answerText) };
      }
      const nextQuestion = ensureDistinctQuestion({
        id: createId("q"),
        type: result.analysis.needsDeepDive ? "deep_dive" : (result.nextQuestion.type || "normal"),
        text: result.nextQuestion.text,
        createdAt: nowIso()
      }, session);
      return { analysis: result.analysis, nextQuestion };
    },
    async nextQuestion(profile, session) {
      try {
        const result = await vertex.generateJson({
          systemInstruction,
          responseSchema: textSchema,
          prompt: `会話の直前の回答に関連する第${session.questions.length + 1}問を1つ作成してください。過去に提示した質問と同じ文面や同じ論点を繰り返さず、必要なら直前の回答を深掘りしてください。\n${interviewContext(profile, session)}`
        });
        return ensureDistinctQuestion({ id: createId("q"), type: result.type || "normal", text: result.text, createdAt: nowIso() }, session);
      } catch (error) {
        logger.warn?.("Gemini next question fallback", { code: error.code, finishReason: error.finishReason });
        return createNextQuestion(session.answers.at(-1)?.analysis, session);
      }
    }
  };
}

export function createDeterministicInterviewAiService() {
  return {
    initialQuestion: async (profile, session) => createInitialQuestion(profile, session),
    analyze: async (profile, session, answerText) => analyzeAnswer(profile, session, answerText),
    analyzeAndNext: async (profile, session, answerText) => {
      const analysis = analyzeAnswer(profile, session, answerText);
      return { analysis, nextQuestion: createNextQuestion(analysis, session, answerText) };
    },
    nextQuestion: async (_profile, session) => createNextQuestion(session.answers.at(-1)?.analysis, session)
  };
}
