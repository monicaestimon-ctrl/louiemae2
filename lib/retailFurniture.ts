import type { Category, CollectionConfig, NavLink } from '../types';

const furniture = '#collection/furniture';
const sofaImage = '/images/brand/furniture-sofa.png';

// Older saved menus replace the defaults entirely. Keep both sources in sync
// without overwriting custom images, links or unrelated collections.
export function furnitureNavigation(links: NavLink[]): NavLink[] {
  return links.map(link => {
    if (link.href !== furniture) return link;
    const children = link.children ?? [];
    const sofas = children.find(item => item.label === 'Sofas');
    const nested = sofas?.children ?? [];
    const sectionals = nested.find(item => item.label === 'Sectionals')
      ?? children.find(item => item.label === 'Sectionals')
      ?? { label: 'Sectionals', href: furniture + '?cat=Sectionals' };
    const others = children.filter(item => item !== sofas && item.label !== 'Sectionals');
    const index = others.findIndex(item => item.label === 'Shop All');
    if (index >= 0 && others[index].href === furniture) {
      others[index] = { ...others[index], href: furniture + '?view=products' };
    }
    others.splice(index + 1, 0, {
      label: 'Sofas', href: furniture + '?cat=Sofas', ...sofas,
      children: [sectionals, ...nested.filter(item => item.label !== 'Sectionals')],
    });
    return { ...link, children: others };
  });
}

export function furnitureCollections(collections: CollectionConfig[]): CollectionConfig[] {
  return collections.map(collection => {
    if (collection.id !== 'furniture') return collection;
    const categories = collection.subcategories;
    const sofas = categories.find(item => item.id === 'sofas' || item.title === 'Sofas');
    const sectionals = categories.find(item => item.id === 'sectionals' || item.title === 'Sectionals');
    const parent: Category = { id: 'sofas', title: 'Sofas', image: sofaImage, ...sofas, isMainCategory: true };
    const child: Category = {
      id: 'sectionals', title: 'Sectionals', image: sofaImage, ...sectionals,
      parentCategoryId: parent.id, parentCategory: parent.title, isMainCategory: false,
    };
    const hasMain = categories.some(item => item.isMainCategory && item !== sofas && item !== sectionals);
    const others = categories.filter(item => item !== sofas && item !== sectionals)
      .map(item => hasMain || item.parentCategoryId || item.parentCategory ? item : { ...item, isMainCategory: true });
    return { ...collection, subcategories: [parent, child, ...others] };
  });
}

// Supplier categories still determine freight. Only normalize the browsing label.
export function furnitureCategory({ category, name }: { category: string; name: string }) {
  if (!/^(furniture|seating|sofas?|sectionals?)$/i.test(category)) return category;
  if (/^sectionals?$/i.test(category) || /\b(sectionals?|corner sofas?)\b/i.test(name)) return 'Sectionals';
  if (/^sofas?$/i.test(category) || /\b(sofas?|loveseats?)\b(?!\s+(tables?|covers?|pillows?|slipcovers?))/i.test(name.trim())) return 'Sofas';
  return category;
}
