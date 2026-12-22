/**
 * The desk's video call: each agent at its own desk in its own office, on camera.
 * The pictures come from ChatGPT (originals in the repo root) and are cut by a
 * Pillow script: every office is 684×378 and ends on its desk's wooden edge; each
 * robot sheet is 4×4 cells of 128 pixels (row 0 idle, 1 talking, 2 typing, 3 nod,
 * thumbs up and two cheering frames), its body cut at y 100 of the cell, the top of
 * the desk.
 *
 * Sizes inside a camera tile are in tile pixels: a tile is 684 of them wide, so one
 * is 100cqw / 684 of the tile's width.
 */
import type { AgentId } from "./debate";

import officeDesk from "./call/office-desk.webp";
import officeNews from "./call/office-news.webp";
import officeFundamentals from "./call/office-fundamentals.webp";
import officeBull from "./call/office-bull.webp";
import officeBear from "./call/office-bear.webp";
import canal from "./call/office-canal.webp";
import robotDesk from "./call/robot-desk.png";
import robotNews from "./call/robot-news.png";
import robotFundamentals from "./call/robot-fundamentals.png";
import robotBull from "./call/robot-bull.png";
import robotBear from "./call/robot-bear.png";
import mugDesk from "./call/mug-desk.png";
import mugNews from "./call/mug-news.png";
import mugFundamentals from "./call/mug-fundamentals.png";
import mugBull from "./call/mug-bull.png";
import mugBear from "./call/mug-bear.png";
import laptopImage from "./call/laptop.png";
import streamLogo from "./call/stream-logo.svg";

export const TILE_WIDTH = 684;
export const TILE_HEIGHT = 378;

export const OFFICES: Readonly<Record<AgentId, string>> = {
  desk: officeDesk,
  news: officeNews,
  fundamentals: officeFundamentals,
  bull: officeBull,
  bear: officeBear,
};
export const CANAL = canal;
export const ROBOTS: Readonly<Record<AgentId, string>> = {
  desk: robotDesk,
  news: robotNews,
  fundamentals: robotFundamentals,
  bull: robotBull,
  bear: robotBear,
};
export const MUGS: Readonly<Record<AgentId, string>> = {
  desk: mugDesk,
  news: mugNews,
  fundamentals: mugFundamentals,
  bull: mugBull,
  bear: mugBear,
};
export const LAPTOP = laptopImage;
export const STREAM_LOGO = streamLogo;

/** Where each office's desk begins, measured on the pictures. */
const LEDGE: Readonly<Record<AgentId, number>> = { desk: 346, news: 346, fundamentals: 337, bull: 337, bear: 344 };

/** One tile pixel, as a length relative to the tile's width. */
export function tp(px: number): string {
  return `${(px * 100) / TILE_WIDTH}cqw`;
}

export type Box = { readonly left: number; readonly top: number; readonly width: number; readonly height: number };

export function boxStyle(box: Box): React.CSSProperties {
  return { left: tp(box.left), top: tp(box.top), width: tp(box.width), height: tp(box.height) };
}

/**
 * Which side of its desk each robot sits on, as in the morning-call GIF: News and
 * Bull on the left with the laptop to their right; the others mirrored.
 */
export type Side = "left" | "right";
export const SIDE: Readonly<Record<AgentId, Side>> = {
  desk: "right",
  news: "left",
  fundamentals: "right",
  bull: "left",
  bear: "right",
};

/** A box on the left side of the tile, or the same box mirrored when the robot sits right. */
function onSide(id: AgentId, box: Box): Box {
  return SIDE[id] === "left" ? box : { ...box, left: TILE_WIDTH - box.left - box.width };
}

/* The robot: a 128-pixel cell drawn 300 tile pixels wide, its cut on the desk. */
const ROBOT_SIZE = 300;
const ROBOT_CUT = 100 / 128;
export function robotBox(id: AgentId): Box {
  return onSide(id, { left: 84, top: LEDGE[id] - ROBOT_CUT * ROBOT_SIZE, width: ROBOT_SIZE, height: ROBOT_SIZE });
}

/*
 * The laptop (210×140 in its file, screen facing left of the viewer) in front of the
 * robot, its keyboard under the robot's near hand. Mirrored for a robot on the right.
 */
const LAPTOP_SCALE = 340 / 210;
export function laptopBox(id: AgentId): Box {
  const height = 140 * LAPTOP_SCALE;
  return onSide(id, { left: 262, top: LEDGE[id] + 30 - height, width: 210 * LAPTOP_SCALE, height });
}

export function mugBox(id: AgentId): Box {
  return onSide(id, { left: 22, top: LEDGE[id] + 20 - 50, width: 56, height: 50 });
}

/**
 * The laptop's screen, a parallelogram in the file: top-left (85, 16), top edge
 * (118.5, −9), left edge (−10, 85.5); mirrored, top-left (6.5, 7), top edge
 * (118.5, 9), left edge (10, 85.5). Content is laid out in an upright box that size
 * and sheared onto it.
 */
export function screenStyle(id: AgentId): React.CSSProperties {
  const laptop = laptopBox(id);
  const left = SIDE[id] === "left";
  const origin = left ? { x: 85, y: 16 } : { x: 6.5, y: 7 };
  const skewY = left ? -9 / 118.5 : 9 / 118.5;
  const skewX = left ? -10 / 85.5 : 10 / 85.5;
  return {
    left: tp(laptop.left + origin.x * LAPTOP_SCALE),
    top: tp(laptop.top + origin.y * LAPTOP_SCALE),
    width: tp(118.5 * LAPTOP_SCALE),
    height: tp(85.5 * LAPTOP_SCALE),
    transform: `matrix(1, ${skewY}, ${skewX}, 1, 0, 0)`,
  };
}

/** What each one does on the call, under its name. */
export const ROLES: Readonly<Record<AgentId, string>> = {
  desk: "Portfolio manager",
  news: "News analyst",
  fundamentals: "Fundamentals analyst",
  bull: "Upside analyst",
  bear: "Risk analyst",
};

/**
 * What a working agent's screen and caption say when its call sends no progress
 * text. These describe the work only: the findings are not known until the reports
 * are back.
 */
export const AT_WORK: Readonly<Record<AgentId, readonly string[]>> = {
  desk: ["Pulling it all together…", "Weighing what they said…", "Going over the numbers…"],
  news: ["Checking the wires…", "Reading the latest headlines…", "On the line with a source…"],
  fundamentals: ["Going through the filings…", "Running the ratios…", "Checking the balance sheet…"],
  bull: ["Building the case for buying…", "Looking for the upside…"],
  bear: ["Looking for what could go wrong…", "Checking the risks…"],
};

export const OPENING_LINE = "Let's get everyone on video.";
