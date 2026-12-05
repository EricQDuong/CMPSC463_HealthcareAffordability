"""Data model for a healthcare region.

A ``Region`` holds:

* communities: towns or neighbourhoods with a population and an insurance mix
* clinics:     care sites with a type and a fee schedule
* roads:       undirected road segments with a travel time in minutes

``Region.build_graph()`` turns it into an ``algorithms.graph.Graph`` in which
communities and clinics are both vertices.

Visit-fee model
---------------
Each clinic lists a ``copays`` table: the out-of-pocket price of one visit for
each insurance type the clinic accepts. For a community health center,
``copays["uninsured"]`` is a sliding-scale fee; for a free clinic it is $0.

If the patient's insurance is not in the table, the clinic may still see them
at its cash ``self_pay_price``. If that price is None (free clinics, which
serve uninsured patients only), the patient is not eligible there.

All prices are illustrative synthetic assumptions, documented in the report;
they are not real price data.
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from algorithms.graph import Graph

INSURANCE_TYPES: Tuple[str, ...] = ("private", "medicaid", "medicare", "uninsured")

INSURANCE_LABELS: Dict[str, str] = {
    "private": "Private insurance",
    "medicaid": "Medicaid",
    "medicare": "Medicare",
    "uninsured": "Uninsured",
}

CLINIC_TYPES: Dict[str, str] = {
    "hospital_outpatient": "Hospital outpatient",
    "urgent_care": "Urgent care",
    "community_health_center": "Community health center",
    "free_clinic": "Free clinic",
}


@dataclass
class Community:
    """A town or neighbourhood. Coordinates are in miles on the region grid."""

    id: str
    name: str
    x: float
    y: float
    population: int
    area: str                                   # "urban" or "rural"
    insurance_mix: Dict[str, float] = field(default_factory=dict)   # shares that sum to 1


@dataclass
class Clinic:
    """A place where patients can be seen."""

    id: str
    name: str
    type: str                                   # a key of CLINIC_TYPES
    x: float
    y: float
    host: str                                   # id of the community it sits in
    copays: Dict[str, float] = field(default_factory=dict)
    self_pay_price: Optional[float] = None      # cash price if insurance not accepted

    def fee_for(self, insurance: str) -> Optional[Tuple[float, str]]:
        """Return (fee in dollars, payment mode), or None if not eligible. O(1)."""
        if insurance in self.copays:
            fee = self.copays[insurance]
            if insurance == "uninsured":
                mode = "free" if fee == 0 else "sliding scale"
            else:
                mode = "in-network copay"
            return fee, mode
        if self.self_pay_price is not None:
            return self.self_pay_price, "self-pay (cash price)"
        return None

    @property
    def type_label(self) -> str:
        return CLINIC_TYPES.get(self.type, self.type)


@dataclass
class Road:
    """Undirected road segment between two vertices (community or clinic ids)."""

    u: str
    v: str
    minutes: float
    miles: float


@dataclass
class Region:
    """A complete scenario: communities, clinics and the roads between them."""

    name: str
    communities: List[Community]
    clinics: List[Clinic]
    roads: List[Road]
    description: str = ""
    seed: Optional[int] = None

    def __post_init__(self) -> None:
        self._community_index = {c.id: c for c in self.communities}
        self._clinic_index = {c.id: c for c in self.clinics}
        self._graph: Optional[Graph] = None

    # ------------------------------------------------------------- lookups
    def community(self, community_id: str) -> Community:
        return self._community_index[community_id]

    def clinic(self, clinic_id: str) -> Clinic:
        return self._clinic_index[clinic_id]

    def has_community(self, community_id: str) -> bool:
        return community_id in self._community_index

    @property
    def community_ids(self) -> List[str]:
        return [c.id for c in self.communities]

    @property
    def clinic_ids(self) -> List[str]:
        return [c.id for c in self.clinics]

    @property
    def populations(self) -> Dict[str, int]:
        return {c.id: c.population for c in self.communities}

    @property
    def total_population(self) -> int:
        return sum(c.population for c in self.communities)

    def label(self, node_id: str) -> str:
        """Display name for a community or clinic id."""
        if node_id in self._community_index:
            return self._community_index[node_id].name
        if node_id in self._clinic_index:
            return self._clinic_index[node_id].name
        return node_id

    # --------------------------------------------------------------- graph
    def build_graph(self) -> Graph:
        """Road network as a Graph (built once, then cached). O(V + E)."""
        if self._graph is None:
            g = Graph()
            for c in self.communities:
                g.add_node(c.id)
            for k in self.clinics:
                g.add_node(k.id)
            for r in self.roads:
                g.add_edge(r.u, r.v, r.minutes)
            self._graph = g
        return self._graph

    # --------------------------------------------------------- serialisation
    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "description": self.description,
            "seed": self.seed,
            "communities": [asdict(c) for c in self.communities],
            "clinics": [asdict(k) for k in self.clinics],
            "roads": [asdict(r) for r in self.roads],
        }

    @classmethod
    def from_dict(cls, data: dict) -> "Region":
        return cls(
            name=data["name"],
            description=data.get("description", ""),
            seed=data.get("seed"),
            communities=[Community(**c) for c in data["communities"]],
            clinics=[Clinic(**k) for k in data["clinics"]],
            roads=[Road(**r) for r in data["roads"]],
        )

    def save_json(self, path: Path) -> None:
        Path(path).write_text(json.dumps(self.to_dict(), indent=2), encoding="utf-8")

    @classmethod
    def load_json(cls, path: Path) -> "Region":
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))
