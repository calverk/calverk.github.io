# Calverk — Evidence

## File validation

Khronos glTF-Validator checked both sample models: 0 errors / 0 warnings. This result applies to glTF file validity only. File validity alone cannot establish structural integrity.

- [OC4 validation report](https://calverk.com/assets/docs/oc4-validation.json)
- [Offshore substation validation report](https://calverk.com/assets/docs/substation-validation.json)

## Numeric comparisons

Maximum nodal drift: 0.000000 mm across 12 OC4 routes between SubDyn, SACS, Sesam and OrcaFlex. Numeric comparisons only. Native solver imports remain unverified. All 12 routes have engineering_review: OPEN. Mass and density deviations are listed separately.

[12 routes](https://calverk.com/assets/docs/routes.json)

## Regression checks

444 regression checks · 390 within tolerance · 35 outside · 16 review · 3 held. Includes 138 converter comparisons and derived cases. Largest failed deviation: 0.058%.

The counts include 75 amplitude checks derived from S-N ranges and 48 scaled or sign-reversed cases. The 35 results outside tolerance include fatigue and density rounding differences.

The numerical tolerance is relative to the absolute reference value, or absolute for a zero reference. Exact equality passes. Otherwise the difference must be strictly below the limit. A zero tolerance requires equality.

DNV-RP-C203 (2011-10) and DNV-RP-C205 (2010-10) reproduce published benchmarks and teaching examples. These historical editions do not establish current code compliance.

[All 444 checks](https://calverk.com/assets/docs/checks.json)

For screening and delivery audits only. Decisions require review and approval by licensed engineers and classification societies where applicable.

[Capability statement](https://calverk.com/assets/docs/Calverk_B2B_Capability_Statement_2026.pdf)

[Sample report](https://calverk.com/assets/docs/Calverk_OC4_Audit.pdf) · [NDA draft](https://calverk.com/assets/docs/Calverk_Mutual_NDA.pdf)

[HTML page](https://calverk.com/benchmarks.html)
