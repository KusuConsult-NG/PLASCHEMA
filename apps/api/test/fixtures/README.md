# Test fixtures

`long-events-lineup.md` is a long document from the State contact centre this repository was forked
from. It is kept only as a test corpus: the retrieval tests use it to check that a document stored in
several chunks is found and given to the model whole. It is not PLASCHEMA content and is never
loaded into a knowledge base.

`inec-plateau-wards.json` is INEC's list of the 207 wards (registration areas) of Plateau State's 17
LGAs, taken from INEC's public polling-unit locator. `plaschema-locations.spec.ts` uses it to check
that every ward in the community table is one INEC has, in the right LGA.
