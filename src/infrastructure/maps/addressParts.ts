export type AddressComponent = {
  long_name?: string;
  types?: string[];
};

export type AddressParts = {
  city?: string;
  locality?: string;
  area?: string;
  state?: string;
  country?: string;
};

function pick(components: AddressComponent[] | undefined, type: string): string | undefined {
  const value = components?.find((component) => component.types?.includes(type))?.long_name?.trim();
  return value || undefined;
}

/** Structured fields from a Google Geocoding `address_components` list. */
export function partsFromGoogleComponents(components: AddressComponent[] | undefined): AddressParts {
  const area =
    pick(components, 'sublocality_level_1') ??
    pick(components, 'sublocality') ??
    pick(components, 'neighborhood');
  const city = pick(components, 'locality') ?? pick(components, 'administrative_area_level_2');
  return {
    city,
    locality: pick(components, 'sublocality_level_2') ?? area,
    area,
    state: pick(components, 'administrative_area_level_1'),
    country: pick(components, 'country'),
  };
}
