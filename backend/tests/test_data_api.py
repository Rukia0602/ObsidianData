import pandas as pd

from app.services.data_api import build_chart_series


def test_chart_series_normalizes_mixed_category_types_before_grouping() -> None:
    dataframe = pd.DataFrame({"category": [1, "1"], "value": [2, 3]})

    bar = build_chart_series(
        dataframe,
        {"type": "bar", "x_col": "category", "y_cols": ["value"], "aggfunc": "sum"},
    )
    pie = build_chart_series(
        dataframe,
        {"type": "pie", "x_col": "category", "y_cols": ["value"], "aggfunc": "sum"},
    )

    assert bar["x"] == ["1"]
    assert bar["series"] == [{"name": "value", "data": [5.0]}]
    assert pie["pie_data"] == [{"name": "1", "value": 5.0}]
