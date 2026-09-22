import styles from "./transcript-replay.module.css";

const SPEAKERS = { mara: "Mara", jon: "Jon", noor: "Noor" } as const;

type Turn = {
  id: string;
  speaker: keyof typeof SPEAKERS;
  text: string;
  overlapGroup?: string;
};

export const CONVERSATION_TRANSCRIPT: readonly Turn[] = [
  {
    id: "question",
    speaker: "mara",
    text: "Can we move the interview to Thursday?",
  },
  { id: "room", speaker: "jon", text: "Thursday works. I can book the room." },
  { id: "lunch", speaker: "mara", text: "After lunch?", overlapGroup: "time" },
  { id: "time", speaker: "jon", text: "Around two?", overlapGroup: "time" },
  {
    id: "invite",
    speaker: "noor",
    text: "Two works for me. I’ll send the invite.",
  },
  { id: "goodbye", speaker: "jon", text: "Great, see you then." },
];

function Utterance({ turn }: { turn: Turn }) {
  return (
    <div
      className={styles.turn}
      data-speaker={turn.speaker}
      data-turn={turn.id}
    >
      <span className={styles.speaker}>{SPEAKERS[turn.speaker]}</span>
      <p className={styles.text}>{turn.text}</p>
    </div>
  );
}

export function RecordedTranscriptReplay({
  className,
  variant = "marketing",
}: {
  className?: string;
  variant?: "marketing" | "playground";
}) {
  const turns = CONVERSATION_TRANSCRIPT.map(
    (turn): Turn =>
      variant === "playground" && turn.id === "invite"
        ? { ...turn, speaker: "mara", text: "Two works. I’ll send the invite." }
        : turn,
  );
  return (
    <figure className={[styles.replay, className].filter(Boolean).join(" ")}>
      <figcaption className={styles.caption}>
        Conversation transcript
      </figcaption>
      <div className={styles.stage}>
        {turns.map((turn, index) => {
          if (!turn.overlapGroup)
            return <Utterance key={turn.id} turn={turn} />;
          if (turns[index - 1]?.overlapGroup === turn.overlapGroup) return null;
          return (
            <div className={styles.overlap} key={turn.overlapGroup}>
              <p className={styles.overlapLabel}>Speaking at the same time</p>
              <div className={styles.overlapTurns}>
                {turns
                  .filter((other) => other.overlapGroup === turn.overlapGroup)
                  .map((other) => (
                    <Utterance key={other.id} turn={other} />
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      <p className={styles.note}>
        {variant === "marketing"
          ? "Illustrative conversation. The free playground supports two speakers."
          : "Illustrative conversation."}
      </p>
    </figure>
  );
}
