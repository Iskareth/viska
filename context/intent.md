Work out which meeting {{användare}} is about to have, from what he just said or dictated, and what he wants
from it. Dictation can garble names: match on sound and meaning, not exact spelling.

What {{förnamn}} said:
"""
{{text}}
"""

It is {{nu}}. Today's calendar (may be empty):
{{events}}

His areas, and the contacts in each (names only):
{{areas}}

Reply with JSON only, nothing before or after it:
{"area": "<area id>", "contact": "<contact slug in that area, or null>", "newContact": "<a name, if he names someone who isn't listed, else null>", "meetingKind": "intern" | "extern" | null, "event": "<event id, or null>", "focus": "<what he wants from the call, in Swedish, one or two short sentences close to his words, or null>", "prepare": true}

Rules:
- Pick an event when what he said matches it: the same company or person, or "nu"/"now" and one is going on.
  The area and the contact then follow the event, unless he clearly says otherwise.
- Without an event, the area follows what he said: a client, a lead or his business's work → the Kunder
  area; a job interview, a recruiter or a company he has applied to → the Privat area; a colleague or his
  employer → that Jobb area.
- meetingKind: "intern" for colleagues in the same company or area, "extern" for anyone from outside, null if
  unclear.
- prepare: true, unless he says to start right away or that there's no time.
- Only use contact slugs and area ids from the lists. Never invent one.
