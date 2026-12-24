/**
 * Who this line is, and the fixed lines it says in its own name.
 *
 * This repository serves the PLASCHEMA Helpline (Plateau State Contributory
 * Healthcare Management Agency). It was forked from the Plateau State
 * Government Citizen Contact Centre, whose name was written out in about a
 * dozen places: farewells, the queue recording, the report read-back, the
 * Hausa welcome. They now all come from here, so the line has one name.
 *
 * Facts about plans, premiums, facilities and offices do NOT belong here: the
 * assistant gives those only from the knowledge index (AGENTS.md §2). The one
 * exception is the helpline number, which callers are told to ring back on.
 *
 * The Hausa and Pidgin lines below are written from the English ones and have
 * not yet been checked by a native speaker on the line (docs/PLASCHEMA_RETARGET_PLAN.md).
 */

export type HelplineLanguage = 'en' | 'ha' | 'pcm';

/** The agency's short name, as callers say it. */
export const AGENCY_SHORT_NAME = 'PLASCHEMA';

/** The agency's full name. */
export const AGENCY_FULL_NAME = 'Plateau State Contributory Healthcare Management Agency';

/** What the line calls itself: "Thank you for calling the PLASCHEMA Helpline." */
export const HELPLINE_NAME = 'PLASCHEMA Helpline';

/** The number callers are told to ring (scripts/plaschema-knowledge-base/01-about-plaschema.md). */
export const HELPLINE_NUMBER = '0700-700-1111';

/** The second number (owner, 24 Dec 2026). */
export const HELPLINE_NUMBER_2 = '0700-257-4222';

/** Both, wherever contact details are listed. A sentence that only says "call us to…" gives the first alone. */
export const HELPLINE_NUMBERS = `${HELPLINE_NUMBER} or ${HELPLINE_NUMBER_2}`;

/** The goodbye said when a call ends, in each call language. */
export const HELPLINE_FAREWELL: Record<HelplineLanguage, string> = {
  en: `Thank you for calling the ${HELPLINE_NAME}. Take good care of yourself. Goodbye.`,
  pcm: `Thank you well well as you call ${HELPLINE_NAME}. Take care of yourself. Bye-bye.`,
  ha: `Mun gode da kiran layin taimako na ${AGENCY_SHORT_NAME}. Allah ya ba ka lafiya, sai an jima.`,
};

/**
 * The Hausa welcome, in the clips it is spoken in: who we are, then the name
 * question (owner's rule, 2 Dec 2026: new Hausa callers are asked their name
 * right after choosing the language).
 */
export const HAUSA_WELCOME_CLIPS: readonly string[] = [
  `Sannu da zuwa layin taimako na ${AGENCY_SHORT_NAME}.`,
  'Don farawa, mene ne cikakken sunanka?',
];

/** The recording a caller hears while every line is busy. */
export const QUEUE_HOLD_TEXT =
  `Thank you for calling the ${HELPLINE_NAME}. ` +
  'All our lines are busy at the moment. Please hold, and you will be answered shortly.';

/**
 * The closing after a complaint is registered (PHASE 10), with the reference.
 * `reference` is already in spoken form. Without the caller's name: a name is
 * never said back (owner, 24 Dec 2026).
 */
export function complaintClosing(reference: string): string {
  return (
    `Once again, thank you for contacting the ${HELPLINE_NAME}. Your complaint has been recorded under reference number ${reference}, ` +
    'and our team will follow it up. You have every right to the care your plan covers, and by reporting this you help us hold ' +
    'every accredited facility to that standard. Is there anything else I can assist you with today, or may I go ahead and end the call?'
  );
}

/** The same closing as a script line, with placeholders, for the prompt and the pre-rendered clips. */
export const COMPLAINT_CLOSING_TEMPLATE =
  "Once again, thank you for contacting the PLASCHEMA Helpline. Your complaint has been recorded under " +
  'reference number [REFERENCE NUMBER], and our team will follow it up. You have every right to the care your plan covers, ' +
  'and by reporting this you help us hold every accredited facility to that standard. Is there anything else I can assist you ' +
  'with today, or may I go ahead and end the call?';
