// GENERATED from packages/contracts/ifc/ifc4-building-elements.json. Do not edit.
export const ifcBuildingElementsData = {
  "schemaVersion": "aimo/ifc4-building-elements/v1",
  "ifcVersion": "IFC4_ADD2_TC1",
  "sources": [
    "https://github.com/buildingSMART/IFC4.3.x-development/tree/master/reference_schemas/IFC4_ADD2_TC1.exp",
    "https://github.com/buildingSMART/IFC4.3.x-development/tree/master/reference_schemas/psd_IFC4_ADD2_TC1"
  ],
  "classes": [
    {
      "name": "IfcWall",
      "predefinedTypes": [
        "MOVABLE",
        "PARAPET",
        "PARTITIONING",
        "PLUMBINGWALL",
        "SHEAR",
        "SOLIDWALL",
        "STANDARD",
        "POLYGONAL",
        "ELEMENTEDWALL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_WallCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "FireRating",
            "Combustible",
            "SurfaceSpreadOfFlame",
            "ThermalTransmittance",
            "IsExternal",
            "LoadBearing",
            "ExtendToStructure",
            "Compartmentation"
          ]
        }
      ]
    },
    {
      "name": "IfcColumn",
      "predefinedTypes": [
        "COLUMN",
        "PILASTER",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ColumnCommon",
          "properties": [
            "Reference",
            "Status",
            "Slope",
            "Roll",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcBeam",
      "predefinedTypes": [
        "BEAM",
        "JOIST",
        "HOLLOWCORE",
        "LINTEL",
        "SPANDREL",
        "T_BEAM",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_BeamCommon",
          "properties": [
            "Reference",
            "Status",
            "Span",
            "Slope",
            "Roll",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcSlab",
      "predefinedTypes": [
        "FLOOR",
        "ROOF",
        "LANDING",
        "BASESLAB",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_SlabCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "FireRating",
            "PitchAngle",
            "Combustible",
            "SurfaceSpreadOfFlame",
            "Compartmentation",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing"
          ]
        }
      ]
    },
    {
      "name": "IfcDoor",
      "predefinedTypes": [
        "DOOR",
        "GATE",
        "TRAPDOOR",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_DoorCommon",
          "properties": [
            "Reference",
            "Status",
            "FireRating",
            "AcousticRating",
            "SecurityRating",
            "DurabilityRating",
            "HygrothermalRating",
            "WaterTightnessRating",
            "MechanicalLoadRating",
            "WindLoadRating",
            "Infiltration",
            "IsExternal",
            "ThermalTransmittance",
            "GlazingAreaFraction",
            "HandicapAccessible",
            "FireExit",
            "HasDrive",
            "SelfClosing",
            "SmokeStop"
          ]
        }
      ]
    },
    {
      "name": "IfcWindow",
      "predefinedTypes": [
        "WINDOW",
        "SKYLIGHT",
        "LIGHTDOME",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_WindowCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "FireRating",
            "SecurityRating",
            "IsExternal",
            "Infiltration",
            "ThermalTransmittance",
            "GlazingAreaFraction",
            "HasSillExternal",
            "HasSillInternal",
            "HasDrive",
            "SmokeStop",
            "FireExit",
            "WaterTightnessRating",
            "MechanicalLoadRating",
            "WindLoadRating"
          ]
        }
      ]
    },
    {
      "name": "IfcStair",
      "predefinedTypes": [
        "STRAIGHT_RUN_STAIR",
        "TWO_STRAIGHT_RUN_STAIR",
        "QUARTER_WINDING_STAIR",
        "QUARTER_TURN_STAIR",
        "HALF_WINDING_STAIR",
        "HALF_TURN_STAIR",
        "TWO_QUARTER_WINDING_STAIR",
        "TWO_QUARTER_TURN_STAIR",
        "THREE_QUARTER_WINDING_STAIR",
        "THREE_QUARTER_TURN_STAIR",
        "SPIRAL_STAIR",
        "DOUBLE_RETURN_STAIR",
        "CURVED_RUN_STAIR",
        "TWO_CURVED_RUN_STAIR",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_StairCommon",
          "properties": [
            "Reference",
            "Status",
            "NumberOfRiser",
            "NumberOfTreads",
            "RiserHeight",
            "TreadLength",
            "NosingLength",
            "WalkingLineOffset",
            "TreadLengthAtOffset",
            "TreadLengthAtInnerSide",
            "WaistThickness",
            "RequiredHeadroom",
            "HandicapAccessible",
            "HasNonSkidSurface",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating",
            "FireExit"
          ]
        }
      ]
    },
    {
      "name": "IfcStairFlight",
      "predefinedTypes": [
        "STRAIGHT",
        "WINDER",
        "SPIRAL",
        "CURVED",
        "FREEFORM",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_StairFlightCommon",
          "properties": [
            "Reference",
            "Status",
            "NumberOfRiser",
            "NumberOfTreads",
            "RiserHeight",
            "TreadLength",
            "NosingLength",
            "WalkingLineOffset",
            "TreadLengthAtOffset",
            "TreadLengthAtInnerSide",
            "Headroom",
            "WaistThickness"
          ]
        }
      ]
    },
    {
      "name": "IfcRoof",
      "predefinedTypes": [
        "FLAT_ROOF",
        "SHED_ROOF",
        "GABLE_ROOF",
        "HIP_ROOF",
        "HIPPED_GABLE_ROOF",
        "GAMBREL_ROOF",
        "MANSARD_ROOF",
        "BARREL_ROOF",
        "RAINBOW_ROOF",
        "BUTTERFLY_ROOF",
        "PAVILION_ROOF",
        "DOME_ROOF",
        "FREEFORM",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_RoofCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcRailing",
      "predefinedTypes": [
        "HANDRAIL",
        "GUARDRAIL",
        "BALUSTRADE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_RailingCommon",
          "properties": [
            "Reference",
            "Status",
            "Height",
            "Diameter",
            "IsExternal"
          ]
        }
      ]
    },
    {
      "name": "IfcCurtainWall",
      "predefinedTypes": [
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CurtainWallCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "FireRating",
            "Combustible",
            "SurfaceSpreadOfFlame",
            "ThermalTransmittance",
            "IsExternal"
          ]
        }
      ]
    },
    {
      "name": "IfcSpace",
      "predefinedTypes": [
        "SPACE",
        "PARKING",
        "GFA",
        "INTERNAL",
        "EXTERNAL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_SpaceCommon",
          "properties": [
            "Reference",
            "IsExternal",
            "GrossPlannedArea",
            "NetPlannedArea",
            "PubliclyAccessible",
            "HandicapAccessible"
          ]
        }
      ]
    },
    {
      "name": "IfcFurniture",
      "predefinedTypes": [
        "CHAIR",
        "TABLE",
        "DESK",
        "BED",
        "FILECABINET",
        "SHELF",
        "SOFA",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_FurnitureTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Style",
            "NominalHeight",
            "NominalLength",
            "NominalDepth",
            "MainColor",
            "IsBuiltIn"
          ]
        }
      ]
    },
    {
      "name": "IfcBuildingElementProxy",
      "predefinedTypes": [
        "COMPLEX",
        "ELEMENT",
        "PARTIAL",
        "PROVISIONFORVOID",
        "PROVISIONFORSPACE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_BuildingElementProxyCommon",
          "properties": [
            "Reference",
            "Status",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcFooting",
      "predefinedTypes": [
        "CAISSON_FOUNDATION",
        "FOOTING_BEAM",
        "PAD_FOOTING",
        "PILE_CAP",
        "STRIP_FOOTING",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_FootingCommon",
          "properties": [
            "Reference",
            "Status",
            "LoadBearing"
          ]
        }
      ]
    },
    {
      "name": "IfcPile",
      "predefinedTypes": [
        "BORED",
        "DRIVEN",
        "JETGROUTING",
        "COHESION",
        "FRICTION",
        "SUPPORT",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_PileCommon",
          "properties": [
            "Reference",
            "Status",
            "LoadBearing"
          ]
        }
      ]
    },
    {
      "name": "IfcRamp",
      "predefinedTypes": [
        "STRAIGHT_RUN_RAMP",
        "TWO_STRAIGHT_RUN_RAMP",
        "QUARTER_TURN_RAMP",
        "TWO_QUARTER_TURN_RAMP",
        "HALF_TURN_RAMP",
        "SPIRAL_RAMP",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_RampCommon",
          "properties": [
            "Reference",
            "Status",
            "RequiredHeadroom",
            "RequiredSlope",
            "HandicapAccessible",
            "HasNonSkidSurface",
            "FireExit",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcRampFlight",
      "predefinedTypes": [
        "STRAIGHT",
        "SPIRAL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_RampFlightCommon",
          "properties": [
            "Reference",
            "Status",
            "Headroom",
            "ClearWidth",
            "Slope",
            "CounterSlope"
          ]
        }
      ]
    },
    {
      "name": "IfcMember",
      "predefinedTypes": [
        "BRACE",
        "CHORD",
        "COLLAR",
        "MEMBER",
        "MULLION",
        "PLATE",
        "POST",
        "PURLIN",
        "RAFTER",
        "STRINGER",
        "STRUT",
        "STUD",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_MemberCommon",
          "properties": [
            "Reference",
            "Status",
            "Span",
            "Slope",
            "Roll",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcPlate",
      "predefinedTypes": [
        "CURTAIN_PANEL",
        "SHEET",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_PlateCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcCovering",
      "predefinedTypes": [
        "CEILING",
        "FLOORING",
        "CLADDING",
        "ROOFING",
        "MOLDING",
        "SKIRTINGBOARD",
        "INSULATION",
        "MEMBRANE",
        "SLEEVING",
        "WRAPPING",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CoveringCommon",
          "properties": [
            "Reference",
            "Status",
            "AcousticRating",
            "FlammabilityRating",
            "FragilityRating",
            "Combustible",
            "SurfaceSpreadOfFlame",
            "Finish",
            "IsExternal",
            "ThermalTransmittance",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcChimney",
      "predefinedTypes": [
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ChimneyCommon",
          "properties": [
            "Reference",
            "Status",
            "NumberOfDrafts",
            "IsExternal",
            "ThermalTransmittance",
            "LoadBearing",
            "FireRating"
          ]
        }
      ]
    },
    {
      "name": "IfcShadingDevice",
      "predefinedTypes": [
        "JALOUSIE",
        "SHUTTER",
        "AWNING",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ShadingDeviceCommon",
          "properties": [
            "Reference",
            "Status",
            "ShadingDeviceType",
            "MechanicalOperated",
            "SolarTransmittance",
            "SolarReflectance",
            "VisibleLightTransmittance",
            "VisibleLightReflectance",
            "ThermalTransmittance",
            "IsExternal",
            "Roughness",
            "SurfaceColor"
          ]
        }
      ]
    },
    {
      "name": "IfcBuildingElementPart",
      "predefinedTypes": [
        "INSULATION",
        "PRECASTPANEL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": []
    },
    {
      "name": "IfcDiscreteAccessory",
      "predefinedTypes": [
        "ANCHORPLATE",
        "BRACKET",
        "SHOE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": []
    },
    {
      "name": "IfcFastener",
      "predefinedTypes": [
        "GLUE",
        "MORTAR",
        "WELD",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": []
    },
    {
      "name": "IfcMechanicalFastener",
      "predefinedTypes": [
        "ANCHORBOLT",
        "BOLT",
        "DOWEL",
        "NAIL",
        "NAILPLATE",
        "RIVET",
        "SCREW",
        "SHEARCONNECTOR",
        "STAPLE",
        "STUDSHEARCONNECTOR",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_MechanicalFastenerCommon",
          "properties": [
            "NominalDiameter",
            "NominalLength"
          ]
        }
      ]
    },
    {
      "name": "IfcReinforcingBar",
      "predefinedTypes": [
        "ANCHORING",
        "EDGE",
        "LIGATURE",
        "MAIN",
        "PUNCHING",
        "RING",
        "SHEAR",
        "STUD",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ReinforcingBarCommon",
          "properties": [
            "Reference",
            "Status",
            "NominalDiameter",
            "BarLength",
            "BarSpacing",
            "BarSurface",
            "BendingShapeCode",
            "BendingParameters"
          ]
        }
      ]
    },
    {
      "name": "IfcReinforcingMesh",
      "predefinedTypes": [
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ReinforcingMeshCommon",
          "properties": [
            "Reference",
            "Status",
            "MeshLength",
            "MeshWidth",
            "LongitudinalBarNominalDiameter",
            "LongitudinalBarSpacing",
            "LongitudinalBarSurface",
            "TransverseBarNominalDiameter",
            "TransverseBarSpacing",
            "TransverseBarSurface",
            "TransverseBarBendingShapeCode",
            "TransverseBarBendingParameters"
          ]
        }
      ]
    },
    {
      "name": "IfcTendon",
      "predefinedTypes": [
        "BAR",
        "COATED",
        "STRAND",
        "WIRE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_TendonCommon",
          "properties": [
            "Reference",
            "Status",
            "NominalDiameter",
            "SheathDiameter"
          ]
        }
      ]
    },
    {
      "name": "IfcTendonAnchor",
      "predefinedTypes": [
        "COUPLER",
        "FIXED_END",
        "TENSIONING_END",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_TendonAnchorCommon",
          "properties": [
            "Reference",
            "Status"
          ]
        }
      ]
    },
    {
      "name": "IfcTransportElement",
      "predefinedTypes": [
        "ELEVATOR",
        "ESCALATOR",
        "MOVINGWALKWAY",
        "CRANEWAY",
        "LIFTINGGEAR",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_TransportElementCommon",
          "properties": [
            "Reference",
            "Status",
            "CapacityPeople",
            "CapacityWeight",
            "FireExit"
          ]
        }
      ]
    },
    {
      "name": "IfcElectricAppliance",
      "predefinedTypes": [
        "DISHWASHER",
        "ELECTRICCOOKER",
        "FREESTANDINGELECTRICHEATER",
        "FREESTANDINGFAN",
        "FREESTANDINGWATERHEATER",
        "FREESTANDINGWATERCOOLER",
        "FREEZER",
        "FRIDGE_FREEZER",
        "HANDDRYER",
        "KITCHENMACHINE",
        "MICROWAVE",
        "PHOTOCOPIER",
        "REFRIGERATOR",
        "TUMBLEDRYER",
        "VENDINGMACHINE",
        "WASHINGMACHINE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ElectricApplianceTypeCommon",
          "properties": [
            "Reference",
            "Status"
          ]
        }
      ]
    },
    {
      "name": "IfcGeographicElement",
      "predefinedTypes": [
        "TERRAIN",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": []
    },
    {
      "name": "IfcDistributionChamberElement",
      "predefinedTypes": [
        "FORMEDDUCT",
        "INSPECTIONCHAMBER",
        "INSPECTIONPIT",
        "MANHOLE",
        "METERCHAMBER",
        "SUMP",
        "TRENCH",
        "VALVECHAMBER",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_DistributionChamberElementCommon",
          "properties": [
            "Reference",
            "Status"
          ]
        }
      ]
    },
    {
      "name": "IfcAirTerminal",
      "predefinedTypes": [
        "DIFFUSER",
        "GRILLE",
        "LOUVRE",
        "REGISTER",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_AirTerminalTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Shape",
            "FaceType",
            "SlotWidth",
            "SlotLength",
            "NumberOfSlots",
            "FlowPattern",
            "AirFlowrateRange",
            "TemperatureRange",
            "DischargeDirection",
            "ThrowLength",
            "AirDiffusionPerformanceIndex",
            "FinishType",
            "FinishColor",
            "MountingType",
            "CoreType",
            "CoreSetHorizontal",
            "CoreSetVertical",
            "HasIntegralControl",
            "FlowControlType",
            "HasSoundAttenuator",
            "HasThermalInsulation",
            "NeckArea",
            "EffectiveArea",
            "AirFlowrateVersusFlowControlElement"
          ]
        }
      ]
    },
    {
      "name": "IfcAirTerminalBox",
      "predefinedTypes": [
        "CONSTANTFLOW",
        "VARIABLEFLOWPRESSUREDEPENDANT",
        "VARIABLEFLOWPRESSUREINDEPENDANT",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_AirTerminalBoxTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "AirflowRateRange",
            "AirPressureRange",
            "NominalAirFlowRate",
            "ArrangementType",
            "ReheatType",
            "HasSoundAttenuator",
            "HasReturnAir",
            "HasFan",
            "NominalInletAirPressure",
            "NominalDamperDiameter",
            "HousingThickness",
            "OperationTemperatureRange",
            "ReturnAirFractionRange"
          ]
        }
      ]
    },
    {
      "name": "IfcBoiler",
      "predefinedTypes": [
        "WATER",
        "STEAM",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_BoilerTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "PressureRating",
            "OperatingMode",
            "HeatTransferSurfaceArea",
            "NominalPartLoadRatio",
            "WaterInletTemperatureRange",
            "WaterStorageCapacity",
            "IsWaterStorageHeater",
            "PartialLoadEfficiencyCurves",
            "OutletTemperatureRange",
            "NominalEnergyConsumption",
            "EnergySource"
          ]
        }
      ]
    },
    {
      "name": "IfcChiller",
      "predefinedTypes": [
        "AIRCOOLED",
        "WATERCOOLED",
        "HEATRECOVERY",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ChillerTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "NominalCapacity",
            "NominalEfficiency",
            "NominalCondensingTemperature",
            "NominalEvaporatingTemperature",
            "NominalHeatRejectionRate",
            "NominalPowerConsumption",
            "CapacityCurve",
            "CoefficientOfPerformanceCurve",
            "FullLoadRatioCurve"
          ]
        }
      ]
    },
    {
      "name": "IfcCoil",
      "predefinedTypes": [
        "DXCOOLINGCOIL",
        "ELECTRICHEATINGCOIL",
        "GASHEATINGCOIL",
        "HYDRONICCOIL",
        "STEAMHEATINGCOIL",
        "WATERCOOLINGCOIL",
        "WATERHEATINGCOIL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CoilTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "OperationalTemperatureRange",
            "AirflowRateRange",
            "NominalSensibleCapacity",
            "NominalLatentCapacity",
            "NominalUA",
            "PlacementType"
          ]
        }
      ]
    },
    {
      "name": "IfcCompressor",
      "predefinedTypes": [
        "DYNAMIC",
        "RECIPROCATING",
        "ROTARY",
        "SCROLL",
        "TROCHOIDAL",
        "SINGLESTAGE",
        "BOOSTER",
        "OPENTYPE",
        "HERMETIC",
        "SEMIHERMETIC",
        "WELDEDSHELLHERMETIC",
        "ROLLINGPISTON",
        "ROTARYVANE",
        "SINGLESCREW",
        "TWINSCREW",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CompressorTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "PowerSource",
            "RefrigerantClass",
            "MinimumPartLoadRatio",
            "MaximumPartLoadRatio",
            "CompressorSpeed",
            "NominalCapacity",
            "IdealCapacity",
            "IdealShaftPower",
            "HasHotGasBypass",
            "ImpellerDiameter"
          ]
        }
      ]
    },
    {
      "name": "IfcCondenser",
      "predefinedTypes": [
        "AIRCOOLED",
        "EVAPORATIVECOOLED",
        "WATERCOOLED",
        "WATERCOOLEDBRAZEDPLATE",
        "WATERCOOLEDSHELLCOIL",
        "WATERCOOLEDSHELLTUBE",
        "WATERCOOLEDTUBEINTUBE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CondenserTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "RefrigerantClass",
            "ExternalSurfaceArea",
            "InternalSurfaceArea",
            "InternalRefrigerantVolume",
            "InternalWaterVolume",
            "NominalHeatTransferArea",
            "NominalHeatTransferCoefficient"
          ]
        }
      ]
    },
    {
      "name": "IfcCooledBeam",
      "predefinedTypes": [
        "ACTIVE",
        "PASSIVE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CooledBeamTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "IsFreeHanging",
            "PipeConnection",
            "WaterFlowControlSystemType",
            "WaterPressureRange",
            "NominalCoolingCapacity",
            "NominalSurroundingTemperatureCooling",
            "NominalSurroundingHumidityCooling",
            "NominalSupplyWaterTemperatureCooling",
            "NominalReturnWaterTemperatureCooling",
            "NominalWaterFlowCooling",
            "NominalHeatingCapacity",
            "NominalSurroundingTemperatureHeating",
            "NominalSupplyWaterTemperatureHeating",
            "NominalReturnWaterTemperatureHeating",
            "NominalWaterFlowHeating",
            "IntegratedLightingType",
            "FinishColor",
            "CoilLength",
            "CoilWidth"
          ]
        }
      ]
    },
    {
      "name": "IfcCoolingTower",
      "predefinedTypes": [
        "NATURALDRAFT",
        "MECHANICALINDUCEDDRAFT",
        "MECHANICALFORCEDDRAFT",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_CoolingTowerTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "NominalCapacity",
            "CircuitType",
            "FlowArrangement",
            "SprayType",
            "CapacityControl",
            "ControlStrategy",
            "NumberOfCells",
            "BasinReserveVolume",
            "LiftElevationDifference",
            "WaterRequirement",
            "OperationTemperatureRange",
            "AmbientDesignDryBulbTemperature",
            "AmbientDesignWetBulbTemperature"
          ]
        }
      ]
    },
    {
      "name": "IfcDamper",
      "predefinedTypes": [
        "BACKDRAFTDAMPER",
        "BALANCINGDAMPER",
        "BLASTDAMPER",
        "CONTROLDAMPER",
        "FIREDAMPER",
        "FIRESMOKEDAMPER",
        "FUMEHOODEXHAUST",
        "GRAVITYDAMPER",
        "GRAVITYRELIEFDAMPER",
        "RELIEFDAMPER",
        "SMOKEDAMPER",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_DamperTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Operation",
            "Orientation",
            "BladeThickness",
            "BladeAction",
            "BladeShape",
            "BladeEdge",
            "NumberofBlades",
            "FaceArea",
            "MaximumAirFlowRate",
            "TemperatureRange",
            "MaximumWorkingPressure",
            "TemperatureRating",
            "NominalAirFlowRate",
            "OpenPressureDrop",
            "LeakageFullyClosed",
            "LossCoefficentCurve",
            "LeakageCurve",
            "RegeneratedSoundCurve",
            "FrameType",
            "FrameDepth",
            "FrameThickness",
            "CloseOffRating"
          ]
        }
      ]
    },
    {
      "name": "IfcDuctFitting",
      "predefinedTypes": [
        "BEND",
        "CONNECTOR",
        "ENTRY",
        "EXIT",
        "JUNCTION",
        "OBSTRUCTION",
        "TRANSITION",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_DuctFittingTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "PressureClass",
            "PressureRange",
            "TemperatureRange"
          ]
        }
      ]
    },
    {
      "name": "IfcDuctSegment",
      "predefinedTypes": [
        "RIGIDSEGMENT",
        "FLEXIBLESEGMENT",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_DuctSegmentTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Shape",
            "WorkingPressure",
            "PressureRange",
            "TemperatureRange",
            "LongitudinalSeam",
            "NominalDiameterOrWidth",
            "NominalHeight",
            "Reinforcement",
            "ReinforcementSpacing"
          ]
        }
      ]
    },
    {
      "name": "IfcDuctSilencer",
      "predefinedTypes": [
        "FLATOVAL",
        "RECTANGULAR",
        "ROUND",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_DuctSilencerTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "HydraulicDiameter",
            "Length",
            "Weight",
            "AirFlowrateRange",
            "WorkingPressureRange",
            "TemperatureRange",
            "HasExteriorInsulation"
          ]
        }
      ]
    },
    {
      "name": "IfcFan",
      "predefinedTypes": [
        "CENTRIFUGALFORWARDCURVED",
        "CENTRIFUGALRADIAL",
        "CENTRIFUGALBACKWARDINCLINEDCURVED",
        "CENTRIFUGALAIRFOIL",
        "TUBEAXIAL",
        "VANEAXIAL",
        "PROPELLORAXIAL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_FanTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "MotorDriveType",
            "CapacityControlType",
            "OperationTemperatureRange",
            "NominalAirFlowRate",
            "NominalTotalPressure",
            "NominalStaticPressure",
            "NominalRotationSpeed",
            "NominalPowerRate",
            "OperationalCriteria",
            "PressureCurve",
            "EfficiencyCurve"
          ]
        }
      ]
    },
    {
      "name": "IfcFilter",
      "predefinedTypes": [
        "AIRPARTICLEFILTER",
        "COMPRESSEDAIRFILTER",
        "ODORFILTER",
        "OILFILTER",
        "STRAINER",
        "WATERFILTER",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_FilterTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Weight",
            "InitialResistance",
            "FinalResistance",
            "OperationTemperatureRange",
            "FlowRateRange",
            "NominalFilterFaceVelocity",
            "NominalMediaSurfaceVelocity",
            "NominalPressureDrop",
            "NominalFlowrate",
            "NominalParticleGeometricMeanDiameter",
            "NominalParticleGeometricStandardDeviation"
          ]
        }
      ]
    },
    {
      "name": "IfcHeatExchanger",
      "predefinedTypes": [
        "PLATE",
        "SHELLANDTUBE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_HeatExchangerTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Arrangement"
          ]
        }
      ]
    },
    {
      "name": "IfcHumidifier",
      "predefinedTypes": [
        "STEAMINJECTION",
        "ADIABATICAIRWASHER",
        "ADIABATICPAN",
        "ADIABATICWETTEDELEMENT",
        "ADIABATICATOMIZING",
        "ADIABATICULTRASONIC",
        "ADIABATICRIGIDMEDIA",
        "ADIABATICCOMPRESSEDAIRNOZZLE",
        "ASSISTEDELECTRIC",
        "ASSISTEDNATURALGAS",
        "ASSISTEDPROPANE",
        "ASSISTEDBUTANE",
        "ASSISTEDSTEAM",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_HumidifierTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "Application",
            "Weight",
            "NominalMoistureGain",
            "NominalAirFlowRate",
            "InternalControl",
            "WaterRequirement",
            "SaturationEfficiencyCurve",
            "AirPressureDropCurve"
          ]
        }
      ]
    },
    {
      "name": "IfcPipeFitting",
      "predefinedTypes": [
        "BEND",
        "CONNECTOR",
        "ENTRY",
        "EXIT",
        "JUNCTION",
        "OBSTRUCTION",
        "TRANSITION",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_PipeFittingTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "PressureClass",
            "PressureRange",
            "TemperatureRange",
            "FittingLossFactor"
          ]
        }
      ]
    },
    {
      "name": "IfcPipeSegment",
      "predefinedTypes": [
        "CULVERT",
        "FLEXIBLESEGMENT",
        "RIGIDSEGMENT",
        "GUTTER",
        "SPOOL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_PipeSegmentTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "WorkingPressure",
            "PressureRange",
            "TemperatureRange",
            "NominalDiameter",
            "InnerDiameter",
            "OuterDiameter"
          ]
        }
      ]
    },
    {
      "name": "IfcPump",
      "predefinedTypes": [
        "CIRCULATOR",
        "ENDSUCTION",
        "SPLITCASE",
        "SUBMERSIBLEPUMP",
        "SUMPPUMP",
        "VERTICALINLINE",
        "VERTICALTURBINE",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_PumpTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "FlowRateRange",
            "FlowResistanceRange",
            "ConnectionSize",
            "TemperatureRange",
            "NetPositiveSuctionHead",
            "NominalRotationSpeed"
          ]
        }
      ]
    },
    {
      "name": "IfcSanitaryTerminal",
      "predefinedTypes": [
        "BATH",
        "BIDET",
        "CISTERN",
        "SHOWER",
        "SINK",
        "SANITARYFOUNTAIN",
        "TOILETPAN",
        "URINAL",
        "WASHHANDBASIN",
        "WCSEAT",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_SanitaryTerminalTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "NominalLength",
            "NominalWidth",
            "NominalDepth",
            "Color"
          ]
        }
      ]
    },
    {
      "name": "IfcTank",
      "predefinedTypes": [
        "BASIN",
        "BREAKPRESSURE",
        "EXPANSION",
        "FEEDANDEXPANSION",
        "PRESSUREVESSEL",
        "STORAGE",
        "VESSEL",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_TankTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "AccessType",
            "StorageType",
            "NominalLengthOrDiameter",
            "NominalWidthOrDiameter",
            "NominalDepth",
            "NominalCapacity",
            "EffectiveCapacity",
            "OperatingWeight",
            "PatternType",
            "EndShapeType",
            "FirstCurvatureRadius",
            "SecondCurvatureRadius",
            "NumberOfSections"
          ]
        }
      ]
    },
    {
      "name": "IfcValve",
      "predefinedTypes": [
        "AIRRELEASE",
        "ANTIVACUUM",
        "CHANGEOVER",
        "CHECK",
        "COMMISSIONING",
        "DIVERTING",
        "DRAWOFFCOCK",
        "DOUBLECHECK",
        "DOUBLEREGULATING",
        "FAUCET",
        "FLUSHING",
        "GASCOCK",
        "GASTAP",
        "ISOLATING",
        "MIXING",
        "PRESSUREREDUCING",
        "PRESSURERELIEF",
        "REGULATING",
        "SAFETYCUTOFF",
        "STEAMTRAP",
        "STOPCOCK",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_ValveTypeCommon",
          "properties": [
            "Reference",
            "Status",
            "ValvePattern",
            "ValveOperation",
            "ValveMechanism",
            "Size",
            "TestPressure",
            "WorkingPressure",
            "FlowCoefficient",
            "CloseOffRating"
          ]
        }
      ]
    },
    {
      "name": "IfcWasteTerminal",
      "predefinedTypes": [
        "FLOORTRAP",
        "FLOORWASTE",
        "GULLYSUMP",
        "GULLYTRAP",
        "ROOFDRAIN",
        "WASTEDISPOSALUNIT",
        "WASTETRAP",
        "USERDEFINED",
        "NOTDEFINED"
      ],
      "psets": [
        {
          "name": "Pset_WasteTerminalTypeCommon",
          "properties": [
            "Reference",
            "Status"
          ]
        }
      ]
    }
  ]
} as const;
