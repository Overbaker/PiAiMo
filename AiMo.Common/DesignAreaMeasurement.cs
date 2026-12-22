// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common
{
    public static class DesignAreaMeasurement
    {
        public static void ValidateIds(Guid[] floor, Guid[] site)
        {
            if (floor == null || site == null || floor.Length == 0 || site.Length == 0 || floor.Length + site.Length > 1000)
                throw new ArgumentException("Explicit floor and site object sets (at most 1000 objects) are required.");
            var all = floor.Concat(site).ToArray();
            if (all.Any(id => id == Guid.Empty) || new HashSet<Guid>(all).Count != all.Length)
                throw new ArgumentException("Object identities must be nonempty and disjoint, without duplicates.");
        }
        public static double SquareMeters(IEnumerable<double> areas, double metersPerUnit)
        {
            if (!Finite(metersPerUnit) || metersPerUnit <= 0) throw new ArgumentException("Unsupported document units.");
            double total = 0;
            foreach (double area in areas)
            {
                if (!Finite(area) || area <= 0) throw new ArgumentException("Every selected area must be positive and finite.");
                total += area * metersPerUnit * metersPerUnit;
            }
            if (!Finite(total) || total <= 0) throw new ArgumentException("Measured area must be positive and finite.");
            return total;
        }
        static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
