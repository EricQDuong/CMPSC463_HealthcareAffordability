"""Healthcare-access domain layer.

This package turns the healthcare scenario into graph problems and calls
the generic algorithms in ``algorithms``.

Modules
-------
region        Data model (communities, clinics, roads) and the visit-fee model.
generator     Seeded synthetic region generator and the region presets.
toy_examples  Small hand-checkable regions and their expected answers.
recommender   Patient view: cheapest clinic within reach.
planner       Planner view: where to open k new clinics.
"""
