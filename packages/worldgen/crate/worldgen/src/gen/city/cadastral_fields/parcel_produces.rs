//! Authoritative mapping from peri-urban and estate parcel labels to their accurate
//! macro `TradeGood` (if any) and concrete human-readable `Produces` label.

use crate::core::TradeGood as G;

/// Human-readable display label for a macro `TradeGood` fallback.
pub fn format_trade_good_label(good: G) -> &'static str {
    match good {
        G::Grain => "Grain",
        G::Fish => "Fish",
        G::Livestock => "Livestock",
        G::Dairy => "Dairy",
        G::Fruit => "Fruit",
        G::Salt => "Salt",
        G::Timber => "Timber",
        G::Stone => "Stone",
        G::Ore => "Ore",
        G::Gems => "Gems",
        G::Wool => "Wool",
        G::Spices => "Spices",
        G::RawSilk => "Raw Silk",
        G::Textiles => "Textiles",
        G::SilkTextiles => "Silk Textiles",
        G::Metalware => "Metalware",
        G::Pottery => "Pottery",
        G::Leatherwork => "Leatherwork",
        G::Spirits => "Spirits",
        G::Cider => "Cider",
        G::Wine => "Wine",
        G::OliveOil => "Olive Oil",
        G::Glassware => "Glassware",
        G::Paper => "Paper",
    }
}

fn orchard_output(label: &str) -> Option<(Option<G>, Option<&'static str>)> {
    Some(match label {
        "Date Palm Grove" => (Some(G::Fruit), Some("Dates")),
        "Pomegranate Grove" => (Some(G::Fruit), Some("Pomegranates")),
        "Fig Orchard" => (Some(G::Fruit), Some("Figs")),
        "Cacao Grove" => (Some(G::Spices), Some("Cacao")),
        "Avocado Orchard" => (Some(G::Fruit), Some("Avocados")),
        "Sapote Orchard" => (Some(G::Fruit), Some("Sapote")),
        "Citrus Orchard" => (Some(G::Fruit), Some("Citrus Fruit")),
        "Mango Orchard" => (Some(G::Fruit), Some("Mangoes")),
        "Pepper Grove" => (Some(G::Spices), Some("Black Pepper")),
        "Banana Grove" => (Some(G::Fruit), Some("Bananas")),
        "Tea Plantation" | "Tea" => (Some(G::Spices), Some("Tea Leaves")),
        "Mulberry Grove" => (Some(G::RawSilk), Some("Raw Silk")),
        "Peach Orchard" => (Some(G::Fruit), Some("Peaches")),
        "Persimmon Orchard" => (Some(G::Fruit), Some("Persimmons")),
        "Wine Vineyard" | "Wine Grapes" => (Some(G::Fruit), Some("Wine Grapes")),
        "Olive Grove" | "Olives" => (Some(G::Fruit), Some("Olives")),
        "Almond Orchard" => (None, Some("Almonds")),
        "Apple Orchard" => (Some(G::Fruit), Some("Apples")),
        "Pear Orchard" => (Some(G::Fruit), Some("Pears")),
        "Plum Orchard" => (Some(G::Fruit), Some("Plums")),
        "Sour-Cherry Orchard" => (Some(G::Fruit), Some("Sour Cherries")),
        "Hop Yard" => (None, Some("Hops")),
        _ => return None,
    })
}

fn pasture_output(label: &str) -> Option<(Option<G>, Option<&'static str>)> {
    Some(match label {
        "Oxen Paddock" => (Some(G::Livestock), Some("Draft Oxen")),
        "Horse Paddock" => (Some(G::Livestock), Some("Draft Horses")),
        "Reindeer Range" => (Some(G::Livestock), Some("Reindeer, Venison")),
        "Alpaca Pasture" => (Some(G::Wool), Some("Alpaca Wool")),
        "Llama Pasture" => (Some(G::Livestock), Some("Pack Llamas")),
        "Mountain Sheep Pasture" | "Sheep Pasture" => (Some(G::Wool), Some("Wool, Mutton")),
        "Goat Pasture" => (Some(G::Dairy), Some("Goat Milk, Cheese")),
        "Cattle Range" | "Cattle Pasture" => (Some(G::Livestock), Some("Beef, Hides")),
        "Camel Pasture" => (Some(G::Livestock), Some("Camels")),
        "Horse Pasture" => (Some(G::Livestock), Some("Horses")),
        "Dairy Pasture" => (Some(G::Dairy), Some("Milk, Cheese")),
        "Hay Meadow" => (None, Some("Hay, Fodder")),
        _ => return None,
    })
}

fn arable_and_garden_output(label: &str) -> Option<(Option<G>, Option<&'static str>)> {
    Some(match label {
        "Fallow" => (None, None),
        "Herb Beds" => (Some(G::Spices), Some("Culinary Herbs")),
        "Chili Plots" => (Some(G::Spices), Some("Chilies")),
        "Ginger Beds" => (Some(G::Spices), Some("Ginger")),
        "Squash Plots" => (None, Some("Squash")),
        "Squash" => (None, Some("Vegetables")),
        "Cabbage Beds" | "Cabbage Plots" => (None, Some("Cabbage")),
        "Lotus Plots" => (None, Some("Lotus Root")),
        "Vegetable Plots" => (None, Some("Vegetables")),
        "Root Crops" => (None, Some("Root Vegetables")),
        "Potatoes" | "Taro" | "Yams" | "Sweet Potato" | "Cassava" => (None, Some("Root Crops")),
        "Field Peas" | "Lentils" => (None, Some("Legumes")),
        "Sesame" => (None, Some("Sesame Oil")),
        "Cotton" => (Some(G::Textiles), Some("Cotton Fiber")),
        "Flax" => (Some(G::Textiles), Some("Linen Fiber")),
        "Maize, Beans & Squash" => (Some(G::Grain), Some("Staple Crops")),
        "Winter Wheat"
        | "Durum Wheat"
        | "Emmer Wheat"
        | "Barley"
        | "Rye"
        | "Oats"
        | "Buckwheat"
        | "Millet"
        | "Sorghum"
        | "Wet Rice"
        | "Glutinous Rice"
        | "Terraced Rice"
        | "Maize"
        | "Amaranth"
        | "Quinoa" => (Some(G::Grain), Some("Grain")),
        _ => return None,
    })
}

fn extractive_and_industrial_output(label: &str) -> Option<(Option<G>, Option<&'static str>)> {
    Some(match label {
        "Stone Quarry" => (Some(G::Stone), Some("Stone")),
        "Marble Quarry" => (Some(G::Stone), Some("Marble")),
        "Granite Quarry" => (Some(G::Stone), Some("Granite")),
        "Limestone Quarry" => (Some(G::Stone), Some("Limestone")),
        "Coastal Saltern" => (Some(G::Salt), Some("Sea Salt")),
        "Brine Saltworks" => (Some(G::Salt), Some("Brine Salt")),
        "Salt Pans" => (Some(G::Salt), Some("Salt")),
        "Timber Yard" => (Some(G::Timber), Some("Timber")),
        "Freight Yard" => (None, None),
        "Silk Dyeworks" => (Some(G::SilkTextiles), Some("Silk Textiles")),
        "Dyeworks" => (Some(G::Textiles), Some("Dyed Cloth")),
        "Tannery" => (Some(G::Leatherwork), Some("Tanned Leather")),
        "Iron Foundry" => (Some(G::Metalware), Some("Ironwork")),
        "Brickworks" => (None, Some("Fired Brick")),
        "Pottery Kilns" => (Some(G::Pottery), Some("Pottery")),
        "Craft Yard" => (Some(G::Metalware), Some("Metalware")),
        "Coal Mine" => (Some(G::Ore), Some("Coal")),
        _ => return None,
    })
}

/// Resolves the truthful `(trade_good, produces_label)` for a parcel `detail_label`.
///
/// Resting fallow fields and freight handling yards return `(None, None)` so the inspector
/// omits `Produces` rather than claiming a bogus trade good. Unknown labels (e.g. mine deposit
/// titles such as `"Ruby Mine"`) pass through `fallback_good` and its formatted label.
pub fn resolve_parcel_output_for_label(
    detail_label: &str,
    fallback_good: Option<G>,
) -> (Option<G>, Option<&'static str>) {
    if let Some(res) = orchard_output(detail_label)
        .or_else(|| pasture_output(detail_label))
        .or_else(|| arable_and_garden_output(detail_label))
        .or_else(|| extractive_and_industrial_output(detail_label))
    {
        return res;
    }
    (fallback_good, fallback_good.map(format_trade_good_label))
}
