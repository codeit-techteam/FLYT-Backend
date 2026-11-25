export interface LatLng {
  lat: number;
  lng: number;
}

export interface RouteResult {
  distanceMeters: number;
  durationSeconds: number;
  /** Google encoded polyline when available. */
  polyline?: string;
  /** Traffic-aware duration when Routes API returns it. */
  durationInTrafficSeconds?: number;
  provider: 'google' | 'development';
}

export interface RouteMatrixElement {
  originIndex: number;
  destinationIndex: number;
  distanceMeters: number;
  durationSeconds: number;
  status: 'OK' | 'ZERO_RESULTS' | 'ERROR';
}

export interface PlaceSuggestion {
  placeId: string;
  primaryText: string;
  secondaryText: string;
  fullText: string;
}

export interface PlaceDetails {
  placeId: string;
  name: string;
  formattedAddress: string;
  location: LatLng;
}

export interface GeocodeResult {
  formattedAddress: string;
  location: LatLng;
  placeId?: string;
  city?: string;
  locality?: string;
  area?: string;
  state?: string;
  country?: string;
}

export interface GetRouteOptions {
  /** Future departure for traffic-aware scheduled quotes when the provider supports it. */
  departureTime?: Date;
}

export interface MapsProvider {
  readonly name: string;
  getRoute(origin: LatLng, destination: LatLng, options?: GetRouteOptions): Promise<RouteResult>;
  getDistanceMatrix(
    origins: LatLng[],
    destinations: LatLng[],
  ): Promise<Array<{ distanceMeters: number; durationSeconds: number }>>;
  computeRouteMatrix(
    origins: LatLng[],
    destinations: LatLng[],
  ): Promise<RouteMatrixElement[]>;
  geocode(address: string): Promise<LatLng | null>;
  reverseGeocode(point: LatLng): Promise<GeocodeResult | null>;
  autocompletePlaces(input: {
    query: string;
    sessionToken?: string;
    locationBias?: LatLng;
    radiusMeters?: number;
  }): Promise<PlaceSuggestion[]>;
  getPlaceDetails(input: {
    placeId: string;
    sessionToken?: string;
  }): Promise<PlaceDetails | null>;
}
