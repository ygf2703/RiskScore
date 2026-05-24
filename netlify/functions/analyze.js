import Busboy from "busboy";
import fs from "fs";
import path from "path";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8"
};

const botInstructions = fs.readFileSync(path.join(process.cwd(), "data", "bot-instructions.txt"), "utf8");
const scenarios = fs.readFileSync(path.join(process.cwd(), "data", "scenarios-source.txt"), "utf8").slice(0, 42000);

function json(statusCode, data) {
  return { statusCode, headers, body: JSON.stringify(data) };
}

function parseMultipart(event) {
  return new Promise((resolve, reject) => {
    const contentType = event.headers["content-type"] || event.headers["Content-Type"];
    if (!contentType || !contentType.includes("multipart/form-data")) {
      reject(new Error("Invalid content type. Expected multipart/form-data."));
      return;
    }

    const fields = {};
    const files = {};
    const busboy = Busboy({
      headers: { "content-type": contentType },
      limits: { files: 4, fileSize: 18 * 1024 * 1024 }
    });

    busboy.on("field", (name, value) => {
      fields[name] = value;
    });

    busboy.on("file", (name, file, info) => {
      const chunks = [];
      const { filename, mimeType } = info;
      const ok = mimeType?.startsWith("image/") || mimeType === "application/pdf";
      if (!ok) {
        file.resume();
        reject(new Error("Only images and PDF files are supported."));
        return;
      }
      file.on("data", chunk => chunks.push(chunk));
      file.on("limit", () => reject(new Error("File is too large. Maximum size is 18MB.")));
      file.on("end", () => {
        files[name] = {
          originalname: filename || `${name}.bin`,
          mimetype: mimeType,
          buffer: Buffer.concat(chunks)
        };
      });
    });

    busboy.on("error", reject);
    busboy.on("finish", () => resolve({ fields, files }));

    const bodyBuffer = Buffer.from(event.body || "", event.isBase64Encoded ? "base64" : "utf8");
    busboy.end(bodyBuffer);
  });
}

function classifyLevel(score) {
  if (score >= 70) return "גבוה";
  if (score >= 26) return "בינוני";
  return "נמוך";
}

function finalRecommendation(score) {
  if (score >= 70) return "לא מומלץ לבצע את הרכישה";
  if (score >= 26) return "מומלץ להיזהר — קיימים סימני אזהרה";
  return "נראה בטוח יחסית";
}

function applySanityChecks(result, answers, hasTicket, detectedFlags = []) {
  let score = Number(result.risk_score ?? 50);
  score = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 50;

  const source = answers.sellerSource || "";
  const payment = answers.paymentMethod || "";
  const price = answers.priceMatch || "";
  const profile = answers.realProfile || "";
  const gut = Number(answers.gutFeeling || 3);
  const flags = [...detectedFlags.map(String), ...(result.risk_flags || []).map(String)].join(" | ");

  const safeSource = /חבר קרוב|משפחה|חבר של חבר/i.test(source);
  const safePayment = /מוגנת|אשראי|ביט.*אחרי|פייבוקס.*אחרי|מזומן/i.test(payment);
  const calmConversation = !/לחץ|מחיקה|נעלמות|אנונימ|סירוב|עכשיו או כלום|תשלום לפני|קריפטו|קוד משיכה/i.test(flags);
  const noMaterialFlags = calmConversation && !/טשטוש.*שם|טשטוש.*גוש|טשטוש.*כיסא|פונט|עריכה|שגיאות/i.test(flags);

  if (safeSource && safePayment && noMaterialFlags && gut <= 3) score = Math.min(score, 25);

  let hardRiskCount = 0;
  if (/קוד משיכה/i.test(payment) && !/אחרי/i.test(payment)) hardRiskCount++;
  if (/קריפטו|וולט|אנונימ/i.test(payment)) hardRiskCount++;
  if (/נמוך משמעותית/i.test(price)) hardRiskCount++;
  if (/לא|לא יודע/i.test(profile)) hardRiskCount++;
  if (/טשטוש.*שם|טשטוש.*שורה|טשטוש.*גוש|טשטוש.*כיסא|סירוב|מחיקות|נעלמות|פלטפורמה אנונימית|לחץ זמן|תשלום לפני/i.test(flags)) hardRiskCount++;
  if (!hasTicket) hardRiskCount++;

  if (hardRiskCount >= 2) score = Math.max(score, 70);
  if (score >= 70 && noMaterialFlags && safePayment && safeSource) score = 50;
  if (score <= 20 && hardRiskCount >= 3) score = 50;

  return { ...result, risk_score: score, risk_level: classifyLevel(score), recommendation: finalRecommendation(score) };
}

function fileToOpenAIContent(file) {
  const b64 = file.buffer.toString("base64");
  if (file.mimetype === "application/pdf") {
    return { type: "input_file", filename: file.originalname || "uploaded.pdf", file_data: `data:application/pdf;base64,${b64}` };
  }
  return { type: "input_image", image_url: `data:${file.mimetype};base64,${b64}` };
}

const outputSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    risk_score: { type: "integer", minimum: 0, maximum: 100 },
    risk_level: { type: "string", enum: ["נמוך", "בינוני", "גבוה"] },
    recommendation: { type: "string" },
    ticket_analysis: { type: "string" },
    chat_analysis: { type: "string" },
    payment_analysis: { type: "string" },
    explanation_points: { type: "array", minItems: 3, maxItems: 6, items: { type: "string" } },
    safety_tips: { type: "array", minItems: 0, maxItems: 5, items: { type: "string" } },
    risk_flags: { type: "array", minItems: 0, maxItems: 10, items: { type: "string" } },
    confidence: { type: "string", enum: ["נמוכה", "בינונית", "גבוהה"] },
    disclaimer: { type: "string" }
  },
  required: ["risk_score", "risk_level", "recommendation", "ticket_analysis", "chat_analysis", "payment_analysis", "explanation_points", "safety_tips", "risk_flags", "confidence", "disclaimer"]
};

export async function handler(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return json(500, { error: "OPENAI_API_KEY חסר. יש להגדיר אותו ב-Netlify Environment variables." });

    const { fields, files } = await parseMultipart(event);
    const ticketFile = files.ticket;
    const chatFile = files.chat;
    if (!chatFile) return json(400, { error: "לא ניתן לבצע הערכת סיכון ללא צילום התכתבות עם המוכר." });

    const answers = JSON.parse(fields.answers || "{}");
    const content = [
      { type: "input_text", text: `נתוני המשתמש:\n${JSON.stringify(answers, null, 2)}\n\nהאם יש כרטיס: ${ticketFile ? "כן" : "לא"}\nהאם יש התכתבות: כן` }
    ];

    if (ticketFile) {
      content.push({ type: "input_text", text: "קובץ הכרטיס לבדיקה:" });
      content.push(fileToOpenAIContent(ticketFile));
    }
    content.push({ type: "input_text", text: "קובץ ההתכתבות עם המוכר לבדיקה:" });
    content.push(fileToOpenAIContent(chatFile));

    const prompt = `${botInstructions}\n\nתרחישי הסיכון לשימוש פנימי בלבד:\n${scenarios}\n\nמשימה: נתח את קובץ הכרטיס ואת קובץ ההתכתבות. אם הכרטיס חסר, המשך עם תוספת סיכון. חובה לבחון את התכתבות המוכר, אמצעי התשלום, מקור המוכר, מחיר, פרופיל ותחושת בטן. אסור לחשוף למשתמש משקלים, חישובים, התאמה לתרחישים או לוגיקה פנימית. החזר JSON בלבד לפי הסכמה. כל הטקסט הגלוי למשתמש בעברית. ה-disclaimer חייב להיות בדיוק: "זהו כלי להערכת סיכון — לא זיהוי מוחלט של זיוף. ההחלטה הסופית שלך בלבד."`;

    const body = {
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      input: [
        { role: "system", content: [{ type: "input_text", text: prompt }] },
        { role: "user", content }
      ],
      text: { format: { type: "json_schema", name: "risk_score_result", strict: true, schema: outputSchema } }
    };

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
      body: JSON.stringify(body)
    });

    const data = await response.json();
    if (!response.ok) return json(500, { error: "שגיאה בניתוח OpenAI", details: data.error?.message || data });

    const text = data.output_text || data.output?.flatMap(o => o.content || []).find(c => c.type === "output_text")?.text;
    if (!text) return json(500, { error: "לא התקבל פלט תקין מהמודל" });

    let parsed = JSON.parse(text);
    parsed = applySanityChecks(parsed, answers, Boolean(ticketFile), parsed.risk_flags || []);
    return json(200, parsed);
  } catch (err) {
    console.error(err);
    return json(500, { error: err.message || "שגיאה כללית" });
  }
}
