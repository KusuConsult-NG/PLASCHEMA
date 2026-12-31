# The Director General's welcome

The voice line plays these three files at the start of every call it answers. They are made once in the DG's voice, cloned on Spitch in PLASCHEMA's own account from the recording the DG gave for that use (owner, 31 Dec 2026), and approved by the owner before they are added. Nothing else may be made in that voice without the owner's approval, and nothing is made in it on a live call.

| File | Words, exactly |
|---|---|
| `good-morning.wav` | Good morning, and welcome to the PLASCHEMA customer support helpline. Our virtual assistant is here to help you. |
| `good-afternoon.wav` | Good afternoon, and welcome to the PLASCHEMA customer support helpline. Our virtual assistant is here to help you. |
| `good-evening.wav` | Good evening, and welcome to the PLASCHEMA customer support helpline. Our virtual assistant is here to help you. |

All three are needed: with one missing, the assistant says the words itself. Format: 8 kHz, 16-bit, mono WAV, with no long silence at either end, at about -24 LUFS (the level of the assistant's voice).

Give Spitch the words with their full stops: without the last one the voice stays up at the end and sounds as if the DG means to go on (31 Dec 2026).

To convert a clip:

    ffmpeg -i morning.m4a -af "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm=I=-24:TP=-3" -ar 8000 -ac 1 -c:a pcm_s16le good-morning.wav
