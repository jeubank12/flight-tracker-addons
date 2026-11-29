// How far away an aircraft can actually be picked out by eye.
//
// Rule of thumb: the smallest dimension the eye sees (usually the height of the
// side profile) has to be about 1.7 ft per statute mile of distance, which is
// roughly one arcminute. A 17 ft object is visible to about 10 mi; a Cessna
// (about 9 ft tall) to about 5 mi.

const HEIGHT_FT = {
  // light singles and trainers
  C150: 8.5, C152: 8.5, C172: 8.9, C182: 9.3, C206: 9.3, P28A: 7.3, P28R: 8, PA28: 7.3,
  SR20: 8.9, SR22: 8.9, DA40: 6.5, DA42: 5.9, BE35: 7.6, BE36: 8.5, M20P: 8.3, C208: 14.2,
  // turboprops / bizjets
  PC12: 14, BE20: 15, BE9L: 14.3, B350: 14.3, C56X: 17, C680: 20, LJ45: 14, CL30: 20,
  CL60: 20.4, GLF4: 25, GLF5: 25.8, GL5T: 25.6, E55P: 16, PC24: 17.4,
  // regional / airline
  CRJ2: 20.7, CRJ7: 24, CRJ9: 24, E170: 32, E75L: 32, E75S: 32, DH8D: 27,
  B737: 41, B738: 41, B739: 41, B38M: 40, B39M: 40, A319: 38.6, A320: 38.6, A321: 38.6,
  A20N: 38.6, A21N: 38.6, B752: 44.5, B763: 52, B772: 61, B77W: 61, B788: 56, A333: 55,
  // military
  TEX2: 10.7, T38: 12.9, F16: 16, F15: 18.5, F18: 15.3, F35: 14, A10: 14.7, B1: 34,
  B2: 17, B52: 40.7, C130: 38.5, C30J: 38.5, C17: 55, K35R: 42, KC46: 52, C5M: 65,
  E3TF: 41, V22: 22, H60: 16.8, UH60: 16.8, H47: 18.9, UH1: 14.4
};

// ADS-B emitter category when the type is unknown.
const CATEGORY_FT = { A1: 9, A2: 15, A3: 38, A4: 44, A5: 55, A6: 15, A7: 13, B1: 5, B4: 6, B6: 3 };

export function sizeFt(ac) {
  return HEIGHT_FT[ac?.t] ?? CATEGORY_FT[ac?.category] ?? 12;
}

/** Farthest distance (nm) at which this aircraft can be seen. */
export function sightRangeNm(ac, ftPerMile = 1.7) {
  return sizeFt(ac) / ftPerMile / 1.15078;
}
