import { describe, expect, it } from 'vitest';
import { INITIAL_SITE_CONTENT } from '../constants';
import { buildCatalogCategoryFilter, matchesCatalogCategoryFilter, validateCollectionTaxonomy } from './productCategories';
import { furnitureCategory, furnitureCollections, furnitureNavigation } from './retailFurniture';

describe('retail furniture', () => {
  const furniture = INITIAL_SITE_CONTENT.collections.find(c => c.id === 'furniture')!;
  const menu = INITIAL_SITE_CONTENT.navLinks.find(item => item.href === '#collection/furniture')!;
  it('upgrades saved menus once and keeps all prior destinations', () => {
    const legacy = { ...menu, children: menu.children!.filter(item => item.label !== 'Sofas') };
    const [updated] = furnitureNavigation([legacy]);
    expect(updated.children).toEqual(expect.arrayContaining(legacy.children));
    expect(updated.children?.find(item => item.label === 'Sofas')?.children).toContainEqual({
      label: 'Sectionals', href: '#collection/furniture?cat=Sectionals',
    });
    expect(furnitureNavigation([updated])).toEqual([updated]);
  });

  it('keeps the existing root tiles and nests Sectionals under Sofas only', () => {
    expect(furnitureCollections([furniture])).toEqual([furniture]);
    expect(validateCollectionTaxonomy([furniture])).toEqual([]);
    const roots = furniture.subcategories.filter(c => c.isMainCategory).map(c => c.title);
    expect(roots).toEqual(expect.arrayContaining(['Sofas', 'Accent Chairs', 'Dining Tables']));
    expect(roots).not.toContain('Sectionals');
    const sofas = buildCatalogCategoryFilter('sofas', furniture);
    const sectionals = buildCatalogCategoryFilter('Sectionals', furniture);
    expect(matchesCatalogCategoryFilter({ category: 'Sectionals' }, sofas)).toBe(true);
    expect(matchesCatalogCategoryFilter({ category: 'Sofas' }, sectionals)).toBe(false);
  });

  it.each([
    ['furniture', 'Bramwell Brown Leather Sofa', 'Sofas'],
    ['Sofas', 'Osborne Velvet Sectional Sofa Left Facing', 'Sectionals'],
    ['Seating', 'Corbin Sofa', 'Sofas'],
    ['Sofas', 'Kensley Ivory Boucle Corner Sofa', 'Sectionals'],
    ['Seating', 'Leather Sofa in Olive', 'Sofas'],
    ['furniture', 'Sofa Table', 'furniture'],
    ['Seating', 'Dining Chair', 'Seating'],
    ['Tables', 'Sofa Table', 'Tables'],
  ])('classifies %s / %s for browsing only', (category, name, expected) => {
    const source = { category, name };
    expect(furnitureCategory(source)).toBe(expected);
    expect(source.category).toBe(category);
  });
});
