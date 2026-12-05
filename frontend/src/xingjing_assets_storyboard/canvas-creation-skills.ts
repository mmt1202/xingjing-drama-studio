import { Aperture, Clapperboard, Film, Image, Waypoints } from "lucide-react";

export const canvasSkills = {
  image: [
    { title: "refineImage", hint: "refineImageHint", ask: "refineImageAsk", icon: Aperture },
    { title: "readImage", hint: "readImageHint", ask: "readImageAsk", icon: Image },
  ],
  video: [
    { title: "planMotion", hint: "planMotionHint", ask: "planMotionAsk", icon: Waypoints },
    { title: "readVideo", hint: "readVideoHint", ask: "readVideoAsk", icon: Film },
    { title: "planShots", hint: "planShotsHint", ask: "planShotsAsk", icon: Clapperboard },
  ],
} as const;

export type CanvasSkill = (typeof canvasSkills)[keyof typeof canvasSkills][number];

export function skillReference(skill: CanvasSkill) {
  if (skill.title === "readImage") return "image";
  if (skill.title === "readVideo") return "video";
}
