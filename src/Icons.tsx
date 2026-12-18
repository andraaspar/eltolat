import type { JSX } from '@solidjs/web';
import type { Heading } from './draw.ts';

/**
 * Single-colour line icons for the buttons, drawn in currentColor on a 24×24
 * grid, so they take the colour of the button they sit in.
 */
function Svg(props: { children: JSX.Element; class?: string }) {
  return (
    <svg class={['icon', props.class]} viewBox="0 0 24 24" aria-hidden="true">
      {props.children}
    </svg>
  );
}

export const MenuIcon = () => (
  <Svg>
    <path d="M4 6.5 H20 M4 12 H20 M4 17.5 H20" />
  </Svg>
);

export const CloseIcon = () => (
  <Svg>
    <path d="M6 6 L18 18 M18 6 L6 18" />
  </Svg>
);

export const PrevIcon = () => (
  <Svg>
    <path d="M15 5 L8 12 L15 19" />
  </Svg>
);

export const NextIcon = () => (
  <Svg>
    <path d="M9 5 L16 12 L9 19" />
  </Svg>
);

export const UndoIcon = () => (
  <Svg>
    <path d="M9 4 L4 9 L9 14 M4 9 H14.5 A5.5 5.5 0 0 1 14.5 20 H10" />
  </Svg>
);

/** A pine tree. */
export const TreeIcon = () => (
  <Svg>
    <path d="M12 2.5 L6.5 10 H9.5 L5 16.5 H19 L14.5 10 H17.5 Z M12 16.5 V21.5" />
  </Svg>
);

/** A house with a door. */
export const HouseIcon = () => (
  <Svg>
    <path d="M3 11 L12 3.5 L21 11 M5.5 9 V20.5 H18.5 V9 M10 20.5 V14.5 H14 V20.5" />
  </Svg>
);

/** A slab of earth with an arrow going down through it, or coming up out of it. */
export const DepthIcon = (props: { down: boolean }) => (
  <Svg>
    <path d="M12 13.5 L21.5 17.75 L12 22 L2.5 17.75 Z" />
    <path d={props.down ? 'M12 2 V11 M8 7 L12 11 L16 7' : 'M12 11 V2 M8 6 L12 2 L16 6'} />
  </Svg>
);

/** Screen angle of each track direction, as the pieces lie on the isometric map. */
const HEADING_ANGLE: Record<Heading, number> = { '-': 0, '\\': 26.57, '|': 90, '/': -26.57 };

/** A length of track (two rails on sleepers) lying the way the heading runs. */
export const TrackIcon = (props: { heading: Heading }) => (
  <Svg>
    <g transform={`rotate(${HEADING_ANGLE[props.heading]} 12 12)`}>
      <path d="M1.5 9.5 H22.5 M1.5 14.5 H22.5" />
      <path class="thin" d="M5 7 V17 M12 7 V17 M19 7 V17" />
    </g>
  </Svg>
);

/** A tunnel portal in the side of a hill, with track running into it. */
export const TunnelIcon = () => (
  <Svg>
    <path d="M1.5 21 C4 11 7.5 4 12 4 S20 11 22.5 21 Z" />
    <path d="M7.5 21 V15.5 A4.5 4.5 0 0 1 16.5 15.5 V21" />
    <path class="thin" d="M10.5 21 L11 16.5 M13.5 21 L13 16.5" />
  </Svg>
);

/** An arched bridge over water, with ramps up to its deck. */
export const BridgeIcon = () => (
  <Svg>
    <path d="M1.5 15 L5 10.5 H19 L22.5 15" />
    <path d="M6.5 10.5 V20 M17.5 10.5 V20 M6.5 18 C8 13.5 16 13.5 17.5 18" />
    <path class="thin" d="M1.5 21.5 C3 20.8 4 20.8 5.5 21.5 M18.5 21.5 C20 20.8 21 20.8 22.5 21.5 M9 21.5 C10.5 20.8 13.5 20.8 15 21.5" />
  </Svg>
);

/** A stick of dynamite with a lit fuse. */
export const DynamiteIcon = () => (
  <Svg>
    <g transform="rotate(30 10 14.5)">
      <rect x="6.5" y="6.5" width="7" height="16" rx="1.5" />
      <path class="thin" d="M6.5 10.5 H13.5 M6.5 18.5 H13.5" />
    </g>
    <path class="thin" d="M14 7.6 C14.3 5.6 15.6 4.4 17.4 4.2" />
    <path class="thin" d="M19.5 1 V2.4 M19.5 4.6 V6 M17 3.5 H18.4 M20.6 3.5 H22 M17.8 1.8 L18.5 2.5 M20.5 4.5 L21.2 5.2 M21.2 1.8 L20.5 2.5 M18.5 4.5 L17.8 5.2" />
  </Svg>
);

/** A hill with an arrow beside it, pointing up or down. */
export const LandIcon = (props: { raise: boolean }) => (
  <Svg>
    <path d="M1.5 21 L8.5 10.5 L12.5 15.5 L15 12.5 L22.5 21 Z" />
    <path d={props.raise ? 'M18 9 V2.5 M15 5.5 L18 2.5 L21 5.5' : 'M18 2.5 V9 M15 6 L18 9 L21 6'} />
  </Svg>
);

/** The map (a diamond, as it lies on the screen) in the four corners of the view. */
export const FitIcon = () => (
  <Svg>
    <path d="M3 8 V3 H8 M16 3 H21 V8 M21 16 V21 H16 M8 21 H3 V16" />
    <path d="M12 8.5 L19 12 L12 15.5 L5 12 Z" />
  </Svg>
);

/** Two rails with a dashed line down the middle, as the lines are shown on the track. */
export const DashesIcon = () => (
  <Svg>
    <path class="thin" d="M2 6 H22 M2 18 H22" />
    <path d="M3.5 12 H6.5 M10.5 12 H13.5 M17.5 12 H20.5" />
  </Svg>
);
