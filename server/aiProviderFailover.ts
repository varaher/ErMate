import { deidentifyText } from "./deidentify.ts";

/**
 * server/aiProviderFailover.ts
 *
 * Server-side Claude layer for:
 * 1. /api/case-discussion
 * 2. /api/rounds-debrief
 *
 * RULE 1 (locked): Discuss and Rounds use Claude Sonnet ONLY. There is NO fallback to any other
 * provider. If Sonnet is unavailable the caller gets an honest "unavailable" result, never a
 * different model's answer. (The two Sonnet versions below are both Claude Sonnet.)
 *
 * Invariants:
 * 1. DPDP Act 2023: the prompt AND the system instruction (which carries the case record) are
 *    de-identified here, once, before anything leaves the server.
 * 2. Provider-neutral output: { success, response, provider: "anthropic", data? }
 * 3. Never exposes API keys, stack traces, or raw provider errors to the client.
 */

export interface FailoverCallResult {
  success: boolean;
  response: string;
  provider?: "anthropic";
  data?: any;
  error?: string;
}

/**
 * Calls Anthropic Claude Sonnet with timeout and recoverable failure detection.
 */
async function callClaudePrimary(
  prompt: string,
  systemInstruction: string,
  expectJson: boolean
): Promise<{ text: string | null; recoverable: boolean; status?: number }> {
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (!anthropicKey || anthropicKey.trim() === "" || anthropicKey === "MY_ANTHROPIC_API_KEY") {
    return { text: null, recoverable: true, status: 401 };
  }

  const sonnetModels = [
    "claude-sonnet-4-6",
    "claude-sonnet-4-5-20250929"
  ];

  for (const modelName of sonnetModels) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 40000); // 40s bound (long answers need time; non-streaming)

      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": anthropicKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelName,
          max_tokens: 2500,
          temperature: 0.0,
          system: expectJson
            ? systemInstruction + " IMPORTANT: Return ONLY valid raw JSON with no preamble, markdown code fences, or formatting wrapper."
            : systemInstruction,
          messages: [{ role: "user", content: prompt }]
        })
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        const contentText = data.content?.[0]?.text || "";
        if (contentText && contentText.trim().length > 0) {
          return { text: contentText, recoverable: false, status: 200 };
        }
      } else {
        const errText = await response.text();
        console.warn(`[FailoverLayer] Claude (${modelName}) returned status ${response.status}: ${errText.slice(0, 120)}`);
        // 429, 5xx or model not found: try the next Claude Sonnet model
      }
    } catch (err: any) {
      console.warn(`[FailoverLayer] Claude (${modelName}) network/timeout:`, err?.message || err);
      // A timeout means the answer is slow, not that the model is missing: stop here and report it honestly.
      if (err?.name === "AbortError") return { text: null, recoverable: true };
    }
  }

  return { text: null, recoverable: true };
}

/**
 * Execute a Clinical Discuss request. Claude Sonnet only.
 */
export async function executeCaseDiscussionWithFailover(
  conversationPrompt: string,
  systemInstruction: string
): Promise<FailoverCallResult> {
  const safePrompt = deidentifyText(conversationPrompt).deidentified;
  const safeSystem = deidentifyText(systemInstruction).deidentified;

  try {
    const claudeResult = await callClaudePrimary(safePrompt, safeSystem, false);
    if (claudeResult.text && claudeResult.text.trim().length > 5) {
      return { success: true, response: claudeResult.text, provider: "anthropic" };
    }
  } catch (err: any) {
    console.warn("[FailoverLayer] Claude Discuss uncaught exception:", err?.message || err);
  }

  return {
    success: false,
    response: "I couldn't complete that response right now. Please try again.",
    error: "I couldn't complete that response right now. Please try again."
  };
}

/**
 * Execute a Clinical Rounds request. Claude Sonnet only. Expects structured JSON.
 */
export async function executeRoundsDebriefWithFailover(
  prompt: string,
  systemInstruction: string
): Promise<FailoverCallResult> {
  const safePrompt = deidentifyText(prompt).deidentified;
  const safeSystem = deidentifyText(systemInstruction).deidentified;

  const parseJsonSafe = (rawText: string) => {
    const clean = rawText.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/, "").trim();
    try {
      return JSON.parse(clean);
    } catch {
      return null;
    }
  };

  try {
    const claudeResult = await callClaudePrimary(safePrompt, safeSystem, true);
    if (claudeResult.text) {
      const parsed = parseJsonSafe(claudeResult.text);
      if (parsed && typeof parsed === "object" && (parsed.content || parsed.response)) {
        const textContent = parsed.content || parsed.response;
        return {
          success: true,
          response: textContent,
          data: {
            ...parsed,
            content: textContent,
            usedLenses: Array.isArray(parsed.usedLenses) ? parsed.usedLenses : []
          },
          provider: "anthropic"
        };
      } else if (claudeResult.text.trim().length > 5) {
        return {
          success: true,
          response: claudeResult.text.trim(),
          data: { content: claudeResult.text.trim(), usedLenses: [] },
          provider: "anthropic"
        };
      }
    }
  } catch (err: any) {
    console.warn("[FailoverLayer] Claude Rounds uncaught exception:", err?.message || err);
  }

  return {
    success: false,
    response: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly.",
    error: "Clinical rounds mentor is temporarily unavailable. Your case data is safe. Please try again shortly."
  };
}