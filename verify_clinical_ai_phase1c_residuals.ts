/**
 * verify_clinical_ai_phase1c_residuals.ts
 *
 * Focused regression suite for the 3 independently confirmed Phase 1C residual defects
 * on commit 14b775f98f3ca9094a37eee6b4c76795587e82ef:
 *   1. AI-11 / AI-18 — Numerical evidence binding in narrative & per-patient Handover completeness
 *   2. AI-20 — Lossless Handover export conversion (tested against ACTUAL exported text)
 *   3. AI-21 — Explicit approved-image processing failure via the actual route handler
 *
 * Designed to FAIL on 14b775f (baseline) and PASS 100% after fixes.
 *
 * Run: npx tsx verify_clinical_ai_phase1c_residuals.ts
 */

import { createHash } from "node:crypto";
import {
  executeClinicalAiTask,
  ModelCircuitBreaker,
  validateClinicalTaskOutput,
  mapHandoverOutputToContract,
} from "./server/aiEngine/index.ts";
import { formatHandoverPlainText } from "./src/utils/handoverModel.ts";
import { shouldChargeResponse } from "./server/services/creditMeter.ts";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(cond: boolean, label: string, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    const msg = detail ? `${label} — ${detail}` : label;
    failures.push(msg);
    console.error(`  FAIL  ${msg}`);
  }
}

function makeApprovedImageBody(opts: {
  imageBase64: string;
  rawText?: string;
  mimeType?: string;
}) {
  const sha = createHash("sha256").update(opts.imageBase64, "utf8").digest("hex");
  return {
    image: opts.imageBase64,
    mimeType: opts.mimeType || "image/jpeg",
    rawText: opts.rawText || "",
    imageApprovedForTransmission: true,
    imageDeidentificationReview: {
      reviewedByClinician: true,
      phiRemovedConfirmed: true,
      redactionMethod: "cropped_redacted",
      imageSha256: sha,
      reviewedAt: new Date().toISOString(),
    },
  };
}

function makeMockRes() {
  let statusCode = 200;
  let jsonBody: any = null;
  const res: any = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: any) {
      jsonBody = body;
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => jsonBody,
  };
  return res;
}

async function run() {
  console.log("=== ErMate Clinical AI Phase 1C Residual Defects Suite ===\n");

  // =========================================================================
  // 1. AI-11 / AI-18 — Numerical Evidence Binding in Narrative & Handover Completeness
  // =========================================================================
  console.log("--- 1. AI-11 / AI-18: Narrative Numerical Binding & Handover Completeness ---");
  {
    // Exact Test A: Cross-patient Lactate swap in narrative summary
    const srcA = "Bed 1: Lactate 2.1.\nBed 2: Lactate 6.2.";
    const outA = {
      patients: [
        { bedNo: "Bed 1", summary: "Lactate 6.2." },
        { bedNo: "Bed 2", summary: "Lactate 2.1." },
      ],
    };
    const resA = validateClinicalTaskOutput("handover_parse", JSON.stringify(outA), srcA);
    check(
      resA.valid === false && resA.errors.some((e) => /AI-03|AI-11|lactate|6\.2|2\.1/i.test(e)),
      "Res1-TestA. Swapped Lactate values in narrative summary (Bed 1: 6.2, Bed 2: 2.1) are REJECTED",
      `valid=${resA.valid}, errors=${JSON.stringify(resA.errors)}`
    );

    // Exact Test B: Cross-patient HR swap in narrative summary
    const srcB = "Bed 1: HR 70.\nBed 2: HR 140.";
    const outB = {
      patients: [
        { bedNo: "Bed 1", summary: "HR 140." },
        { bedNo: "Bed 2", summary: "HR 70." },
      ],
    };
    const resB = validateClinicalTaskOutput("handover_parse", JSON.stringify(outB), srcB);
    check(
      resB.valid === false && resB.errors.some((e) => /AI-03|AI-11|hr|140|70/i.test(e)),
      "Res1-TestB. Swapped HR values in narrative summary (Bed 1: HR 140, Bed 2: HR 70) are REJECTED",
      `valid=${resB.valid}, errors=${JSON.stringify(resB.errors)}`
    );

    // Exact Test C: Per-patient Handover completeness — omitting documented HR 140 and Lactate 6.2
    const srcC = "Bed 1: Fever. HR 140. Lactate 6.2.";
    const outC = {
      patients: [{ bedNo: "Bed 1", summary: "Fever." }],
    };
    const resC = validateClinicalTaskOutput("handover_parse", JSON.stringify(outC), srcC);
    check(
      resC.valid === false &&
        resC.requiresClinicianReview === true &&
        resC.errors.some((e) => /AI-18|incomplete|omitted|hr|lactate/i.test(e)),
      "Res1-TestC. Handover omitting documented HR 140 and Lactate 6.2 ('Bed 1 summary: Fever.') is REJECTED",
      `valid=${resC.valid}, review=${resC.requiresClinicianReview}, errors=${JSON.stringify(resC.errors)}`
    );

    // Engine billing gate for Test C: incomplete Handover must NOT be verified_ai_success or billable
    const engC = await executeClinicalAiTask(
      {
        taskId: "handover_parse",
        mode: "production_baseline",
        sourceText: srcC,
        skipUsageLogging: true,
      },
      {
        adapters: {
          anthropic: async () => ({ rawText: JSON.stringify(outC), inputTokens: 80, outputTokens: 30, latencyMs: 20 }),
          google: async () => ({ rawText: JSON.stringify(outC), inputTokens: 80, outputTokens: 30, latencyMs: 20 }),
        },
        circuitBreaker: new ModelCircuitBreaker(),
      }
    );
    check(
      engC.ok === false &&
        engC.verificationStatus === "incomplete_clinician_review" &&
        engC.requiresClinicianReview === true &&
        engC.billing.chargeable === false,
      "Res1-TestC-Engine. Incomplete Handover returns incomplete_clinician_review with billing.chargeable=false",
      `ok=${engC.ok}, status=${engC.verificationStatus}, chargeable=${engC.billing.chargeable}`
    );

    // Narrative fields beyond summary: ABCDE, progressNotes, investigations string
    const srcOtherFields = "Bed 1: BP 120/80, SpO2 98%, Troponin 0.02 ng/mL.\nBed 2: BP 80/50, SpO2 88%, Troponin 1.45 ng/mL.";
    const outOtherFieldsLeak = {
      patients: [
        {
          bedNo: "Bed 1",
          abcde: { circulation: "BP 80/50" },
          progressNotes: "SpO2 98%",
          investigations: "Troponin 0.02 ng/mL",
          summary: "BP 120/80, SpO2 98%, Troponin 0.02 ng/mL.",
        },
        {
          bedNo: "Bed 2",
          abcde: { circulation: "BP 80/50" },
          progressNotes: "SpO2 88%",
          investigations: "Troponin 1.45 ng/mL",
          summary: "BP 80/50, SpO2 88%, Troponin 1.45 ng/mL.",
        },
      ],
    };
    const resOtherLeak = validateClinicalTaskOutput("handover_parse", JSON.stringify(outOtherFieldsLeak), srcOtherFields);
    check(
      resOtherLeak.valid === false && resOtherLeak.errors.some((e) => /bp|80\/50|AI-03|AI-11/i.test(e)),
      "Res1-1d. Cross-patient BP 80/50 leaked into Bed 1 ABCDE field is REJECTED",
      `valid=${resOtherLeak.valid}, errors=${JSON.stringify(resOtherLeak.errors)}`
    );

    // Serial timestamp swap in narrative ("Lactate 4.2 at 10:00 -> 2.1 at 12:00", swapped times in output)
    const srcSerial = "Bed 1: Sepsis. Lactate 4.2 mmol/L at 10:00 -> 2.1 mmol/L at 12:00.";
    const outSerialSwappedTime = {
      patients: [
        {
          bedNo: "Bed 1",
          summary: "Sepsis. Lactate 4.2 mmol/L (12:00) -> 2.1 mmol/L (10:00).",
        },
      ],
    };
    const resSerialSwap = validateClinicalTaskOutput("handover_parse", JSON.stringify(outSerialSwappedTime), srcSerial);
    check(
      resSerialSwap.valid === false && resSerialSwap.errors.some((e) => /AI-03|time|12:00|10:00|lactate/i.test(e)),
      "Res1-1e. Swapped observation timestamps on serial Lactate values in narrative are REJECTED",
      `valid=${resSerialSwap.valid}, errors=${JSON.stringify(resSerialSwap.errors)}`
    );

    // Positive control 1: Correctly matched multi-patient values pass
    const outValidAB = {
      patients: [
        { bedNo: "Bed 1", summary: "Lactate 2.1." },
        { bedNo: "Bed 2", summary: "Lactate 6.2." },
      ],
    };
    const resPos1 = validateClinicalTaskOutput("handover_parse", JSON.stringify(outValidAB), srcA);
    check(
      resPos1.valid === true,
      "Res1-Pos1. Correctly matched Bed 1 (Lactate 2.1) and Bed 2 (Lactate 6.2) PASS",
      `errors=${JSON.stringify(resPos1.errors)}`
    );

    // Positive control 2: Valid serial results with matching observation times pass
    const outValidSerial = {
      patients: [
        {
          bedNo: "Bed 1",
          investigations: ["Lactate 4.2 mmol/L (10:00)", "Lactate 2.1 mmol/L (12:00)"],
          summary: "Sepsis. Lactate improved from 4.2 mmol/L at 10:00 to 2.1 mmol/L at 12:00.",
        },
      ],
    };
    const resPos2 = validateClinicalTaskOutput("handover_parse", JSON.stringify(outValidSerial), srcSerial);
    check(
      resPos2.valid === true,
      "Res1-Pos2. Valid serial Lactate values with matching observation times PASS",
      `errors=${JSON.stringify(resPos2.errors)}`
    );

    // Positive control 3: Valid equivalent numeric formatting & units (2.10 === 2.1, gm/dL === g/dL, 18400 === 18,400, 98.6 F === 98.6°F)
    const srcEquiv = "Bed 1: Temp 98.6°F, Hb 11.2 gm/dL, WBC 18,400, Lactate 2.1 mmol/L.";
    const outEquiv = {
      patients: [
        {
          bedNo: "Bed 1",
          vitals: { temp: "98.6 F" },
          investigations: ["Hb 11.2 g/dL", "WBC 18400", "Lactate 2.10 mmol/l"],
          summary: "Temp 98.6 F, Hb 11.2 g/dL, WBC 18400, Lactate 2.10 mmol/l.",
        },
      ],
    };
    const resPos3 = validateClinicalTaskOutput("handover_parse", JSON.stringify(outEquiv), srcEquiv);
    check(
      resPos3.valid === true,
      "Res1-Pos3. Valid equivalent units and formatting (2.10/2.1, gm/dL/g/dL, 18,400/18400, 98.6°F/98.6 F) PASS",
      `errors=${JSON.stringify(resPos3.errors)}`
    );
  }

  // =========================================================================
  // 2. AI-20 — Lossless Handover Export Conversion (Examining ACTUAL Exported Text)
  // =========================================================================
  console.log("\n--- 2. AI-20: Lossless Handover Export Text Verification ---");
  {
    const hoFixture = {
      patients: [
        {
          id: "case-res-20",
          sourceCaseId: "case-res-20",
          sourceRevision: "rev-snap-99",
          bedNo: "Bed 5",
          ageSex: "54M",
          weightKg: 72,
          triageCategory: "P2 (Urgent)",
          presentingComplaint: "Cough and fever",
          diagnosis: "Community-acquired pneumonia",
          vitals: { hr: 110, bp: "124/78", rr: 22, spo2: 94, painScore: 8, timestamp: "10:10" },
          vitalsHistory: [
            { timestamp: "09:45", hr: 118, bp: "118/72", rr: 24, spo2: 92, painScore: 9 },
          ],
          investigations: [
            { name: "CXR", result: "Right lower zone opacity", timestamp: "10:05" },
            { name: "Lactate", value: "2.8", unit: "mmol/L", flag: "HIGH", referenceRange: "0.5-2.0", timestamp: "10:00" },
          ],
          treatmentGiven: [
            { name: "Paracetamol", dose: "500 mg", route: "PO", frequency: "STAT", status: "given", timeGiven: "10:15" },
            { drugName: "Morphine", dose: "2 mg", route: "IV", status: "held", timeGiven: "10:20" },
          ],
          medicationsOrdered: [
            { name: "Ceftriaxone", dose: "2 g", route: "IV", frequency: "OD", status: "ordered" },
            { drugName: "Azithromycin", dose: "500 mg", route: "IV", status: "planned" },
          ],
          procedures: [
            { name: "IV cannulation", time: "10:30", performer: "clinician A", complications: "Hematoma" },
          ],
          infusions: [
            { name: "Noradrenaline", dose: "0.1 mcg/kg/min", startTime: "10:25", stopTime: "11:00", status: "stopped" },
          ],
          pendingTasks: ["Repeat SpO2 in 1h"],
          summary: "CAP with mild hypoxia.",
        },
      ],
    };

    const mapped: any = mapHandoverOutputToContract(hoFixture);
    const exportText = formatHandoverPlainText(mapped.canonicalRows || []);
    const row0 = mapped.canonicalRows?.[0] || {};

    check(
      !exportText.includes("[object Object]"),
      "Res2-0. Exported plain text contains zero '[object Object]' artifacts"
    );

    // Exact Reproduction 1: Investigation object with name + result ("Right lower zone opacity")
    check(
      exportText.includes("CXR") &&
        exportText.includes("Right lower zone opacity") &&
        exportText.includes("Lactate") &&
        exportText.includes("2.8") &&
        exportText.includes("mmol/L") &&
        exportText.includes("HIGH") &&
        exportText.includes("0.5-2.0") &&
        exportText.includes("10:05") &&
        exportText.includes("10:00"),
      "Res2-1. Exported text preserves investigation name + actual result ('Right lower zone opacity'), value, unit, flag, referenceRange & timestamps",
      exportText
    );

    // Exact Reproduction 2: Medication object using schema alias `name` (not `drugName`) + dose/route/status/time + given vs ordered vs held vs planned
    check(
      exportText.includes("Paracetamol") &&
        exportText.includes("500 mg") &&
        exportText.includes("PO") &&
        exportText.includes("10:15") &&
        /Morphine.*2 mg.*IV.*held/i.test(exportText) &&
        /Ceftriaxone.*2 g.*IV/i.test(exportText) &&
        /Azithromycin.*500 mg.*IV/i.test(exportText) &&
        /ordered/i.test(row0.planToBeDone || "") &&
        /planned/i.test(row0.planToBeDone || "") &&
        !/Ceftriaxone/i.test(row0.planDone || ""),
      "Res2-2. Exported text preserves medication `name` & `drugName` aliases, dose/route/freq/time, and given vs ordered vs held vs planned distinctions",
      `planDone=${row0.planDone} | planToBeDone=${row0.planToBeDone}`
    );

    // Exact Reproduction 3: Procedure object with time, performer & complications (plural!)
    check(
      exportText.includes("IV cannulation") &&
        exportText.includes("10:30") &&
        exportText.includes("clinician A") &&
        exportText.includes("Hematoma"),
      "Res2-3. Exported text preserves procedure name, time ('10:30'), performer ('clinician A') and complication ('Hematoma')",
      `planDone=${row0.planDone}`
    );

    // Exact Reproduction 4: Vitals object with painScore 8 (strictly in Latest Vitals / row0.vitals!)
    check(
      /Latest Vitals:.*HR 110.*Pain\s*(?:score)?\s*[:=]?\s*8/i.test(exportText) &&
        /HR 110/.test(row0.vitals || "") &&
        /Pain\s*(?:score)?\s*[:=]?\s*8/i.test(row0.vitals || ""),
      "Res2-4. Exported text preserves HR 110 AND painScore 8 inside Latest Vitals from vitals object",
      `vitals=${row0.vitals}`
    );

    // Exact Reproduction 5: Single timed observation in vitalsHistory must NOT be silently discarded
    check(
      exportText.includes("09:45") && exportText.includes("HR 118"),
      "Res2-5. Single timed observation in vitalsHistory ('09:45', 'HR 118') is preserved in exported text",
      `vitalsTrend=${row0.vitalsTrend} | arrivalVitals=${row0.arrivalVitals}`
    );

    // Infusion start, stop, status & stable snapshot identity preserved
    check(
      exportText.includes("Noradrenaline") &&
        exportText.includes("10:25") &&
        exportText.includes("11:00") &&
        /stopped/i.test(exportText) &&
        row0.id === "case-res-20" &&
        row0.sourceCaseId === "case-res-20" &&
        row0.sourceRevision === "rev-snap-99",
      "Res2-6. Exported text preserves infusion start/stop/status and canonical row preserves stable patient identity & sourceRevision",
      `planDone=${row0.planDone} | id=${row0.id} rev=${row0.sourceRevision}`
    );
  }

  // =========================================================================
  // 3. AI-21 — Explicit Image Processing Failure via Actual Route Handler
  // =========================================================================
  console.log("\n--- 3. AI-21: Explicit Image Processing Failure (Actual Route Execution) ---");
  {
    const extMod: any = await import("./server/routes/extraction.routes.ts");
    const routeFactory = extMod.createHandoverParseStructuredHandler;
    check(
      typeof routeFactory === "function",
      "Res3-0. Server exports createHandoverParseStructuredHandler for actual route execution with mocked provider"
    );

    if (typeof routeFactory === "function") {
      const sampleImg = Buffer.from("clinician-redacted-handover-image-bytes-v2").toString("base64");
      let textExtractorCalls = 0;

      const mockExtractText = async (rawText: string) => {
        textExtractorCalls++;
        return {
          success: true,
          data: {
            name: "Bed 4",
            ageGender: "48M",
            triage: "P2 (Urgent)",
            vitals: "HR 96, BP 128/80",
            presentingComplaint: rawText,
            rawNotes: rawText,
          },
        };
      };

      // 3a. Approved combined image + text when vision provider REJECTS -> MUST NOT silently fall back to text & return 200!
      textExtractorCalls = 0;
      const handlerReject = routeFactory({
        runImageVision: async () => {
          throw new Error("Vision provider HTTP 503 overloaded");
        },
        runTextExtraction: mockExtractText,
      });
      const resReject = makeMockRes();
      await handlerReject(
        {
          body: makeApprovedImageBody({
            imageBase64: sampleImg,
            rawText: "Bed 4: fever 101F, HR 96",
          }),
        } as any,
        resReject
      );
      const rejBody = resReject.getBody();
      check(
        resReject.getStatus() >= 500 &&
          rejBody?.success === false &&
          rejBody?.code === "IMAGE_PROCESSING_FAILED" &&
          rejBody?.imageProcessed === false &&
          rejBody?.imagePreserved === true &&
          rejBody?.canRetryImage === true &&
          rejBody?.canContinueTextOnly === true &&
          textExtractorCalls === 0 &&
          shouldChargeResponse(resReject.getStatus(), rejBody) === false,
        "Res3-1. Approved combined image+text provider rejection returns explicit failure (no silent text fallback, input preserved, retry/text-only offered, 0 credits charged)",
        `status=${resReject.getStatus()}, textCalls=${textExtractorCalls}, body=${JSON.stringify(rejBody)}`
      );

      // 3b. Approved combined image + text when vision provider TIMES OUT -> explicit timeout failure, 0 credits charged
      textExtractorCalls = 0;
      const handlerTimeout = routeFactory({
        runImageVision: async () => {
          const err: any = new Error("Vision provider request timed out");
          err.code = "TIMEOUT";
          throw err;
        },
        runTextExtraction: mockExtractText,
      });
      const resTimeout = makeMockRes();
      await handlerTimeout(
        {
          body: makeApprovedImageBody({
            imageBase64: sampleImg,
            rawText: "Bed 4: chest pain",
          }),
        } as any,
        resTimeout
      );
      const toBody = resTimeout.getBody();
      check(
        resTimeout.getStatus() === 504 &&
          toBody?.success === false &&
          toBody?.code === "IMAGE_PROCESSING_TIMEOUT" &&
          toBody?.imageProcessed === false &&
          toBody?.imagePreserved === true &&
          textExtractorCalls === 0 &&
          shouldChargeResponse(resTimeout.getStatus(), toBody) === false,
        "Res3-2. Approved combined image+text provider timeout returns 504 IMAGE_PROCESSING_TIMEOUT (no silent text fallback, 0 credits charged)",
        `status=${resTimeout.getStatus()}, textCalls=${textExtractorCalls}, body=${JSON.stringify(toBody)}`
      );

      // 3c. Approved image-only when vision provider FAILS -> explicit failure, canContinueTextOnly=false, 0 credits charged
      const resImgOnlyFail = makeMockRes();
      await handlerReject(
        {
          body: makeApprovedImageBody({
            imageBase64: sampleImg,
            rawText: "",
          }),
        } as any,
        resImgOnlyFail
      );
      const iofBody = resImgOnlyFail.getBody();
      check(
        resImgOnlyFail.getStatus() >= 500 &&
          iofBody?.success === false &&
          iofBody?.imageProcessed === false &&
          iofBody?.imagePreserved === true &&
          iofBody?.canRetryImage === true &&
          iofBody?.canContinueTextOnly === false &&
          shouldChargeResponse(resImgOnlyFail.getStatus(), iofBody) === false,
        "Res3-3. Approved image-only failure returns explicit failure with canRetryImage=true, canContinueTextOnly=false, 0 credits charged",
        `status=${resImgOnlyFail.getStatus()}, body=${JSON.stringify(iofBody)}`
      );

      // 3d. Successful retry on approved image -> 200 OK with imageProcessed=true and chargeable
      let attemptCount = 0;
      const handlerRetry = routeFactory({
        runImageVision: async () => {
          attemptCount++;
          if (attemptCount === 1) throw new Error("Transient vision failure");
          return {
            name: "Bed 4",
            ageGender: "48M",
            triage: "P2 (Urgent)",
            vitals: "HR 96, BP 128/80",
            presentingComplaint: "Fever",
            rawNotes: "Bed 4: fever",
            structuredSBAR: { situation: "Fever", background: "None", assessment: "HR 96", recommendation: "Obs" },
          };
        },
        runTextExtraction: mockExtractText,
      });
      const resTry1 = makeMockRes();
      await handlerRetry({ body: makeApprovedImageBody({ imageBase64: sampleImg, rawText: "Bed 4: fever" }) } as any, resTry1);
      const resTry2 = makeMockRes();
      await handlerRetry({ body: makeApprovedImageBody({ imageBase64: sampleImg, rawText: "Bed 4: fever" }) } as any, resTry2);
      check(
        resTry1.getStatus() >= 500 &&
          resTry2.getStatus() === 200 &&
          resTry2.getBody()?.success === true &&
          resTry2.getBody()?.imageProcessed === true &&
          shouldChargeResponse(resTry2.getStatus(), resTry2.getBody()) === true,
        "Res3-4. Retry after approved-image failure succeeds cleanly on second attempt with imageProcessed=true",
        `try1=${resTry1.getStatus()}, try2=${resTry2.getStatus()}, body2=${JSON.stringify(resTry2.getBody())}`
      );

      // 3e. Explicit text-only continuation after image failure -> succeeds on text AND explicitly identifies image was NOT processed
      textExtractorCalls = 0;
      const resTextCont = makeMockRes();
      await handlerReject(
        {
          body: {
            image: null,
            rawText: "Bed 4: fever 101F, HR 96",
            textOnlyContinuationAfterImageFailure: true,
          },
        } as any,
        resTextCont
      );
      const tcBody = resTextCont.getBody();
      check(
        resTextCont.getStatus() === 200 &&
          tcBody?.success === true &&
          tcBody?.imageProcessed === false &&
          tcBody?.processingMode === "text_only_after_image_failure" &&
          typeof tcBody?.imageSkippedNotice === "string" &&
          /image was not processed/i.test(tcBody.imageSkippedNotice) &&
          textExtractorCalls === 1,
        "Res3-5. Explicit text-only continuation processes text and clearly identifies that the image was not processed",
        `status=${resTextCont.getStatus()}, body=${JSON.stringify(tcBody)}`
      );
    }

    // 3f. Client HandoverView & handoverImageApproval never fabricate a fallback card on image processing failure
    const fs = await import("node:fs");
    const path = await import("node:path");
    const handoverUiSrc = fs.readFileSync(path.join(process.cwd(), "src/components/HandoverView.tsx"), "utf8");
    check(
      handoverUiSrc.includes("IMAGE_PROCESSING_FAILED") &&
        handoverUiSrc.includes("IMAGE_PROCESSING_TIMEOUT") &&
        handoverUiSrc.includes("textOnlyContinuationAfterImageFailure") &&
        handoverUiSrc.includes("imageSkippedNotice"),
      "Res3-6. HandoverView.tsx handles IMAGE_PROCESSING_FAILED/TIMEOUT without fallback card fabrication and supports explicit text-only continuation notice"
    );
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    console.error("Failed checks:\n - " + failures.join("\n - "));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("Residual suite crashed:", err);
  process.exit(1);
});
