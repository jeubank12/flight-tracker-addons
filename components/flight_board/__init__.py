"""Flight board: draws the Flight Tracker add-on's board feed on a HUB75 display.

The drawing code lives in flight_board.h (plain C++, tested against the
add-on's renderer). This component only makes it available to lambdas:

    external_components:
      - source: github://jeubank12/flight-tracker-addons@main
        components: [flight_board]
    flight_board:
"""
import esphome.codegen as cg
import esphome.config_validation as cv

CONFIG_SCHEMA = cv.Schema({})


async def to_code(config):
    cg.add_global(cg.RawStatement('#include "esphome/components/flight_board/flight_board.h"'))
