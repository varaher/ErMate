import React from "react";
import { Mic, PenLine } from "lucide-react";

/**
 * Two big home tiles, same look as the ER home: purple Voice scribe on the left, green Manual entry on the right.
 * Used by the ICU and OPD home screens. The parent decides what each tap does.
 */
interface Props {
  onVoice: () => void;
  onManual: () => void;
  voiceHint?: string;
  manualHint?: string;
  coachPrefix?: string;
}

export default function VoiceManualTiles({ onVoice, onManual, voiceHint = "Dictate in your language", manualHint = "Type the note yourself", coachPrefix }: Props) {
  return (
    <div className="grid grid-cols-2 gap-3" data-testid="voice-manual-tiles">
      <button type="button" onClick={onVoice} data-coach={coachPrefix ? `${coachPrefix}-voice` : undefined}
        className="flex flex-col justify-between p-4 min-h-[118px] rounded-3xl text-left text-white bg-gradient-to-br from-purple-500 to-purple-700 shadow-md active:scale-[0.98] transition-transform cursor-pointer">
        <Mic className="w-7 h-7" aria-hidden="true" />
        <div>
          <span className="block text-[17px] font-extrabold">Voice scribe</span>
          <span className="block text-[12.5px] opacity-90">{voiceHint}</span>
        </div>
      </button>
      <button type="button" onClick={onManual} data-coach={coachPrefix ? `${coachPrefix}-manual` : undefined}
        className="flex flex-col justify-between p-4 min-h-[118px] rounded-3xl text-left text-white bg-gradient-to-br from-emerald-500 to-emerald-700 shadow-md active:scale-[0.98] transition-transform cursor-pointer">
        <PenLine className="w-7 h-7" aria-hidden="true" />
        <div>
          <span className="block text-[17px] font-extrabold">Manual entry</span>
          <span className="block text-[12.5px] opacity-90">{manualHint}</span>
        </div>
      </button>
    </div>
  );
}