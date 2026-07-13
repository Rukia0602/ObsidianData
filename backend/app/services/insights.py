import pandas as pd


def calculate_insights(df: pd.DataFrame) -> dict[str, int | float]:
    """Return JSON-safe descriptive metrics without rendering or file I/O."""
    numeric = df.select_dtypes(include="number")
    total_cells = int(df.shape[0] * df.shape[1])
    missing_cells = int(df.isna().sum().sum())
    completeness = round((total_cells - missing_cells) / total_cells * 100, 2) if total_cells else 0
    return {
        "row_count": int(len(df)),
        "col_count": int(len(df.columns)),
        "numeric_column_count": int(len(numeric.columns)),
        "category_column_count": int(len(df.columns) - len(numeric.columns)),
        "missing_value_count": missing_cells,
        "completeness_rate": completeness,
    }
