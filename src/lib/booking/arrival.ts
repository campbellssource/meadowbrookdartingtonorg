// Getting in, and leaving: what a hirer needs on the day.
//
// One source for the confirmation, amendment and reminder emails and the booking
// web page, so they cannot drift apart. The directions differ per room and live in
// Keystatic (`gettingIn`, `beforeYouGo`); how the keypad works and the list that
// applies to every room live here.

import type { AllocatedDoorCode } from './door-code.ts';

/** Who a hirer rings if something is wrong on the day (a door code that fails, say). */
export const HELP_PHONE = { display: '07725 972868', tel: '+447725972868' };
export const HELP_LINE = `Any issues, please call Michael on ${HELP_PHONE.display}.`;

/** Asked of every hirer, whichever room. The same ask as clause 5 of the hire terms. */
export const LEAVING_ALL_ROOMS: readonly string[] = [
  'Turn off the lights.',
  'Turn off any heaters.',
  'Close the windows.',
  'Close the doors behind you.',
  'Leave the room tidy for the next person.',
];

export interface ArrivalInput {
  doorCode?: AllocatedDoorCode | null;
  /** Directions to this room, one per entry. */
  gettingIn?: readonly string[];
  /** Extra leaving steps for this room only. */
  beforeYouGo?: readonly string[];
  capacityNote?: string;
}

export interface ArrivalInfo {
  /** Digits only. Always present it with the # -- the lock ignores a code without one. */
  code: string | null;
  codeNote: string | null;
  directions: string[];
  /** How to use the keypad. Empty when there is no code. */
  keypad: string[];
  leaving: string[];
  goodToKnow: string | null;
}

/**
 * What to tell a booker about their code. The phone-number explanation is only
 * offered when the code really is their number -- a generated code described
 * that way would send someone to the door with the wrong four digits.
 */
export function doorCodeNote(d: AllocatedDoorCode): string {
  return d.source === 'phone'
    ? 'Your door code is the last four digits of your mobile number. It works for the length of your booking.'
    : 'Your door code works for the length of your booking.';
}

export function arrivalInfo(input: ArrivalInput): ArrivalInfo {
  const d = input.doorCode ?? null;
  return {
    code: d?.code ?? null,
    codeNote: d ? doorCodeNote(d) : null,
    directions: [...(input.gettingIn ?? [])],
    keypad: d ? [
      'Tap the keypad to wake it up.',
      `Enter ${d.code} and then press #. The door will not open until you press #.`,
      'If it does not work first time, please try again.',
    ] : [],
    leaving: [...(input.beforeYouGo ?? []), ...LEAVING_ALL_ROOMS],
    goodToKnow: input.capacityNote || null,
  };
}
