export const DEFAULT_ICON = "ic_location_home_badge";
const PHARMACY_ICONS = new Set(["pharmacy", "pharmacy_cross", "pharmacy_bowl"]);

export const LOCATION_ICONS = new Map([
  ["ic_location_home_badge","Дім"],
  ["ic_location_apartments","Квартира"],
  ["ic_location_cottage","Дача"],
  ["ic_location_office","Офіс"],
  ["ic_location_warehouse","Склад"],
  ["ic_location_shop","Магазин"],
  ["ic_location_cafe","Кав’ярня"],
  ["ic_location_car","Гараж / авто"],
  ["ic_location_family","Родина"],
  ["ic_location_school","Школа"],
  ["ic_location_hospital","Лікарня"],
  ["ic_location_charger","Зарядна станція"],
  ["ic_location_star","Зірка"],
  ["ic_location_tower","Вишка зв’язку"],
  ["ic_location_router","Роутер"],
  ["ic_location_cart","Кошик"],
  ["ic_location_park","Парк"],
  ["ic_location_bulb","Лампочка"],
  ["ic_location_pin","Локація"],
  ["ic_location_headphones","Навушники"],
  ["ic_location_server_room","Серверна"],
  ["ic_location_network_node","Вузол зв’язку"],
  ["ic_location_battery","Акумулятор"],
  ["ic_location_fiber","Оптика"],
  ["ic_location_generator","Генератор"],
  ["ic_location_surveillance","Камера / Охорона"],
  ["ic_location_workshop","Майстерня"],
  ["ic_location_shelter","Укриття"],
  ["ic_location_computer","Комп’ютер"],
  ["ic_location_laptop","Ноутбук"],
  ["ic_location_socket","Розетка"],
  ["ic_location_smartphone","Смартфон"],
  ["ic_location_inverter","Інвертор"],
  ["ic_location_diesel","Дизель"],
  ["ic_location_solar_panel","Сонячна панель"],
]);

export function locationIconId(id) {
  if (PHARMACY_ICONS.has(id)) return "ic_location_hospital";
  return LOCATION_ICONS.has(id) ? id : DEFAULT_ICON;
}

export function locationIconUrl(id) {
  return `./assets/icons/${locationIconId(id)}.webp`;
}
