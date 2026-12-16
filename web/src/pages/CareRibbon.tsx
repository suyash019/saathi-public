import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import { InfinityRibbon, useReducedMotion } from "../components/InfinityRibbon";

export default function CareRibbon() {
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(reduced);
  useEffect(() => setPaused(reduced), [reduced]);
  const label = paused ? "Play animation" : "Pause animation";
  return <div className="care-ribbon">
    <InfinityRibbon paused={paused} />
    <button type="button" aria-label={label} title={label} onClick={() => setPaused(value => !value)}>
      {paused ? <Play size={15}/> : <Pause size={15}/>}
    </button>
  </div>;
}
